package com.linkai.companion.net

import com.linkai.companion.data.TranscriptTurn
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

interface ElizabethSocketListener {
    fun onReady()
    fun onAudio(base64Pcm24k: String)
    fun onInterrupted()
    fun onTurnComplete()
    fun onResumptionHandle(handle: String)
    fun onInputTranscript(text: String)
    fun onOutputTranscript(text: String)
    fun onDisconnected(reason: String)
}

/**
 * Direct full-duplex WebSocket client for Elizabeth's existing /live engine
 * (voice: en-us-tavi, personality: warm-expressive, bank office ambience, memory)
 * plus memory extraction via /api/memory/extract.
 */
class LinkAiWebSocketClient(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
) {
    private var webSocket: WebSocket? = null

    fun connect(
        serverUrl: String,
        userName: String,
        userMemories: List<String>,
        resumptionHandle: String?,
        resumeContext: String?,
        autoGreet: Boolean,
        listener: ElizabethSocketListener
    ) {
        disconnect()
        val cleanBase = serverUrl.trim().trimEnd('/')
        val wsBase = when {
            cleanBase.startsWith("https://") -> "wss://" + cleanBase.removePrefix("https://")
            cleanBase.startsWith("http://") -> "ws://" + cleanBase.removePrefix("http://")
            else -> "wss://$cleanBase"
        }

        val request = Request.Builder()
            .url("$wsBase/live")
            .build()

        webSocket = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val startPayload = JSONObject().apply {
                    put("type", "start")
                    put("voiceName", "en-us-tavi")
                    put("personaId", "warm-expressive")
                    put("environmentId", "office-meeting")
                    put("autoGreet", autoGreet)
                    if (userName.isNotBlank()) put("userName", userName)
                    if (userMemories.isNotEmpty()) {
                        put("userMemories", JSONArray(userMemories))
                    }
                    if (!resumptionHandle.isNullOrBlank()) {
                        put("resumptionHandle", resumptionHandle)
                    }
                    if (!resumeContext.isNullOrBlank()) {
                        put("resumeContext", resumeContext)
                    }
                }
                webSocket.send(startPayload.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val json = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (json.optString("type")) {
                    "ready" -> listener.onReady()
                    "audio" -> {
                        val data = json.optString("data")
                        if (data.isNotEmpty()) listener.onAudio(data)
                    }
                    "interrupted" -> listener.onInterrupted()
                    "turn_complete" -> listener.onTurnComplete()
                    "resumption_handle" -> {
                        val handle = json.optString("handle")
                        if (handle.isNotBlank()) listener.onResumptionHandle(handle)
                    }
                    "input_transcript" -> {
                        val piece = json.optString("text")
                        if (piece.isNotBlank()) listener.onInputTranscript(piece)
                    }
                    "output_transcript" -> {
                        val piece = json.optString("text")
                        if (piece.isNotBlank()) listener.onOutputTranscript(piece)
                    }
                    "closed", "error" -> {
                        listener.onDisconnected(json.optString("reason", json.optString("message", "Disconnected")))
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                listener.onDisconnected(t.message ?: "Connection lost")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                listener.onDisconnected(reason.ifBlank { "Closed" })
            }
        })
    }

    fun sendAudioChunk(base64Pcm16k: String) {
        webSocket?.send(
            JSONObject()
                .put("type", "audio")
                .put("data", base64Pcm16k)
                .toString()
        )
    }

    fun sendEnd() {
        webSocket?.send(JSONObject().put("type", "end").toString())
    }

    fun disconnect() {
        webSocket?.close(1000, "Done")
        webSocket = null
    }

    suspend fun extractMemories(
        serverUrl: String,
        transcript: List<TranscriptTurn>,
        existingMemories: List<String>
    ): List<String> = withContext(Dispatchers.IO) {
        if (transcript.isEmpty()) return@withContext existingMemories
        try {
            val cleanBase = serverUrl.trim().trimEnd('/')
            val turnsArr = JSONArray()
            transcript.takeLast(30).forEach { t ->
                turnsArr.put(
                    JSONObject()
                        .put("speaker", t.speaker)
                        .put("text", t.text)
                )
            }
            val payload = JSONObject()
                .put("transcript", turnsArr)
                .put("existingMemories", JSONArray(existingMemories))

            val request = Request.Builder()
                .url("$cleanBase/api/memory/extract")
                .post(payload.toString().toRequestBody("application/json".toMediaType()))
                .build()

            httpClient.newCall(request).execute().use { res ->
                if (!res.isSuccessful) return@withContext existingMemories
                val body = res.body?.string().orEmpty()
                val arr = JSONObject(body).optJSONArray("memories") ?: return@withContext existingMemories
                List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotBlank() }
            }
        } catch (_: Exception) {
            existingMemories
        }
    }
}
