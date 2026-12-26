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
    private val apiHttpClient: OkHttpClient by lazy {
        httpClient.newBuilder()
            .pingInterval(0, TimeUnit.SECONDS)
            .connectTimeout(8, TimeUnit.SECONDS)
            .writeTimeout(8, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .callTimeout(10, TimeUnit.SECONDS)
            .build()
    }

    @Volatile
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
        if (!cleanBase.startsWith("https://")) {
            listener.onDisconnected("HTTPS server URL required")
            return
        }
        val wsBase = "wss://" + cleanBase.removePrefix("https://")

        val request = try {
            Request.Builder()
                .url("$wsBase/live")
                .build()
        } catch (e: IllegalArgumentException) {
            listener.onDisconnected(e.message ?: "Invalid server URL")
            return
        }

        val socket = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (this@LinkAiWebSocketClient.webSocket !== webSocket) return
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
                runCatching { webSocket.send(startPayload.toString()) }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (this@LinkAiWebSocketClient.webSocket !== webSocket) return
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
                        listener.onDisconnected(
                            json.optString("reason", json.optString("message", "Disconnected"))
                        )
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (this@LinkAiWebSocketClient.webSocket !== webSocket) return
                listener.onDisconnected(t.message ?: "Connection lost")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (this@LinkAiWebSocketClient.webSocket !== webSocket) return
                listener.onDisconnected(reason.ifBlank { "Closed" })
            }
        })
        webSocket = socket
    }

    fun sendAudioChunk(base64Pcm16k: String) {
        val current = webSocket ?: return
        runCatching {
            current.send(
                JSONObject()
                    .put("type", "audio")
                    .put("data", base64Pcm16k)
                    .toString()
            )
        }
    }

    fun sendEnd() {
        val current = webSocket ?: return
        runCatching {
            current.send(JSONObject().put("type", "end").toString())
        }
    }

    fun disconnect() {
        val previous = webSocket
        webSocket = null
        runCatching { previous?.close(1000, "Done") }
    }

    suspend fun extractMemories(
        serverUrl: String,
        transcript: List<TranscriptTurn>,
        existingMemories: List<String>
    ): List<String> = withContext(Dispatchers.IO) {
        if (transcript.isEmpty()) return@withContext existingMemories
        val cleanBase = serverUrl.trim().trimEnd('/')
        if (!cleanBase.startsWith("https://")) return@withContext existingMemories
        try {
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

            apiHttpClient.newCall(request).execute().use { res ->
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
