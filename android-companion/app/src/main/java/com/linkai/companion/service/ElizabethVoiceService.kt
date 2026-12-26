package com.linkai.companion.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.linkai.companion.MainActivity
import com.linkai.companion.R
import com.linkai.companion.audio.CompanionAudioRouter
import com.linkai.companion.data.AudioRoute
import com.linkai.companion.data.AudioRouteOption
import com.linkai.companion.data.ConnectionState
import com.linkai.companion.data.MemoryStore
import com.linkai.companion.data.TranscriptTurn
import com.linkai.companion.data.VoiceState
import com.linkai.companion.net.ElizabethSocketListener
import com.linkai.companion.net.LinkAiWebSocketClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data class VoiceServiceSnapshot(
    val isActive: Boolean = false,
    val connectionState: ConnectionState = ConnectionState.OFFLINE,
    val voiceState: VoiceState = VoiceState.IDLE,
    val isMuted: Boolean = false,
    val activeRoute: AudioRoute = AudioRoute.SPEAKER,
    val availableRoutes: List<AudioRouteOption> = emptyList(),
    val bluetoothName: String? = null,
    val audioLevel: Float = 0f
)

/**
 * Persistent background voice assistant service keeping Elizabeth live across
 * screen locks, app switches, Bluetooth changes, and temporary signal drops.
 */
class ElizabethVoiceService : Service() {

    companion object {
        const val CHANNEL_ID = "elizabeth_voice_assistant"
        const val NOTIFICATION_ID = 7201

        const val ACTION_START = "com.linkai.companion.ACTION_START"
        const val ACTION_STOP = "com.linkai.companion.ACTION_STOP"
        const val ACTION_TOGGLE_MUTE = "com.linkai.companion.ACTION_TOGGLE_MUTE"
        const val ACTION_SET_ROUTE = "com.linkai.companion.ACTION_SET_ROUTE"
        const val ACTION_INTERRUPT = "com.linkai.companion.ACTION_INTERRUPT"

        private val _snapshot = MutableStateFlow(VoiceServiceSnapshot())
        val snapshot: StateFlow<VoiceServiceSnapshot> = _snapshot.asStateFlow()
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val wsClient = LinkAiWebSocketClient()
    private lateinit var memoryStore: MemoryStore
    private lateinit var audioRouter: CompanionAudioRouter
    private var wakeLock: PowerManager.WakeLock? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private var userWantsActive = false
    private var reconnectAttempt = 0
    private var reconnectJob: Job? = null
    private var resumptionHandle: String? = null
    private val transcript = mutableListOf<TranscriptTurn>()
    private var lastUserBuffer = ""
    private var lastAiBuffer = ""

    override fun onCreate() {
        super.onCreate()
        memoryStore = MemoryStore(this)
        createNotificationChannel()
        val initialRoute = memoryStore.preferredRoute

        audioRouter = CompanionAudioRouter(
            context = this,
            scope = scope,
            onRoutesChanged = { routes, btName ->
                _snapshot.value = _snapshot.value.copy(
                    availableRoutes = routes,
                    bluetoothName = btName
                )
            },
            onLevelChanged = { lvl ->
                _snapshot.value = _snapshot.value.copy(audioLevel = lvl)
            }
        )
        _snapshot.value = _snapshot.value.copy(activeRoute = initialRoute)
        audioRouter.startDeviceMonitoring()
        registerNetworkMonitor()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                if (!startSession()) {
                    return START_NOT_STICKY
                }
            }
            ACTION_STOP -> {
                stopSession()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_MUTE -> toggleMute()
            ACTION_INTERRUPT -> {
                audioRouter.flushPlayback()
                if (!_snapshot.value.isMuted && userWantsActive) {
                    _snapshot.value = _snapshot.value.copy(voiceState = VoiceState.LISTENING)
                }
            }
            ACTION_SET_ROUTE -> {
                val raw = intent.getStringExtra("route")
                val route = runCatching { AudioRoute.valueOf(raw ?: "") }
                    .getOrDefault(AudioRoute.SPEAKER)
                memoryStore.preferredRoute = route
                audioRouter.applyRoute(route)
                _snapshot.value = _snapshot.value.copy(activeRoute = route)
            }
        }
        return if (userWantsActive) START_STICKY else START_NOT_STICKY
    }

    private fun startForegroundTyped(notification: Notification, requireMic: Boolean) {
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val base = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            } else {
                0
            }
            val hasMic = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (requireMic && hasMic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                base or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                base
            }
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, types)
    }

    private fun startSession(): Boolean {
        val url = MemoryStore.normalizeServerUrl(memoryStore.serverUrl)
        val hasMic = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (url.isEmpty() || !hasMic) {
            // Satisfy startForegroundService contract on Android 8–15 before stopping
            runCatching {
                startForegroundTyped(buildNotification("Setup required"), requireMic = false)
            }
            _snapshot.value = _snapshot.value.copy(
                isActive = false,
                connectionState = ConnectionState.OFFLINE,
                voiceState = VoiceState.IDLE
            )
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return false
        }

        if (userWantsActive) return true
        userWantsActive = true
        reconnectAttempt = 0
        resumptionHandle = null
        transcript.clear()
        lastUserBuffer = ""
        lastAiBuffer = ""

        startForegroundTyped(buildNotification("Connecting..."), requireMic = true)
        acquireWakeLock()
        audioRouter.requestAudioFocus()

        // Prefer Bluetooth headset automatically when connected
        val available = audioRouter.refreshRoutes()
        val chosenRoute = if (available.any { it.route == AudioRoute.BLUETOOTH }) {
            AudioRoute.BLUETOOTH
        } else {
            memoryStore.preferredRoute
        }
        audioRouter.applyRoute(chosenRoute)
        audioRouter.startPlayback()
        audioRouter.setMuted(false)

        _snapshot.value = _snapshot.value.copy(
            isActive = true,
            isMuted = false,
            activeRoute = chosenRoute,
            connectionState = ConnectionState.CONNECTING,
            voiceState = VoiceState.IDLE
        )

        openLiveSocket(isReconnect = false)
        return true
    }

    private fun openLiveSocket(isReconnect: Boolean) {
        if (!userWantsActive) return
        reconnectJob?.cancel()

        val resumeContext = if (isReconnect && transcript.isNotEmpty()) {
            transcript.takeLast(6).joinToString(" | ") {
                "${if (it.speaker == "ai") "Elizabeth" else "User"}: ${it.text}"
            }
        } else null

        wsClient.connect(
            serverUrl = memoryStore.serverUrl,
            userName = memoryStore.userName,
            userMemories = memoryStore.getMemories(),
            resumptionHandle = if (isReconnect) resumptionHandle else null,
            resumeContext = resumeContext,
            autoGreet = !isReconnect,
            listener = object : ElizabethSocketListener {
                override fun onReady() {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        reconnectAttempt = 0
                        val muted = _snapshot.value.isMuted
                        audioRouter.setMuted(muted)
                        val captureStarted = audioRouter.startCapture { chunk ->
                            wsClient.sendAudioChunk(chunk)
                        }
                        _snapshot.value = _snapshot.value.copy(
                            connectionState = ConnectionState.CONNECTED,
                            voiceState = if (muted || !captureStarted) VoiceState.MUTED else VoiceState.LISTENING
                        )
                        updateNotification(if (muted) "Muted" else "Listening")
                    }
                }

                override fun onAudio(base64Pcm24k: String) {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        audioRouter.enqueuePcm24k(base64Pcm24k)
                        if (_snapshot.value.voiceState != VoiceState.SPEAKING) {
                            _snapshot.value = _snapshot.value.copy(voiceState = VoiceState.SPEAKING)
                            updateNotification("Speaking")
                        }
                    }
                }

                override fun onInterrupted() {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        // Instant voice interruption: flush speaker buffer immediately
                        audioRouter.flushPlayback()
                        val muted = _snapshot.value.isMuted
                        _snapshot.value = _snapshot.value.copy(
                            voiceState = if (muted) VoiceState.MUTED else VoiceState.LISTENING
                        )
                        updateNotification(if (muted) "Muted" else "Listening")
                    }
                }

                override fun onTurnComplete() {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        commitTurnBuffers()
                        val muted = _snapshot.value.isMuted
                        _snapshot.value = _snapshot.value.copy(
                            voiceState = if (muted) VoiceState.MUTED else VoiceState.LISTENING
                        )
                        updateNotification(if (muted) "Muted" else "Listening")
                    }
                }

                override fun onResumptionHandle(handle: String) {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        resumptionHandle = handle
                    }
                }

                override fun onInputTranscript(text: String) {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        lastUserBuffer = "$lastUserBuffer $text".trim().takeLast(240)
                    }
                }

                override fun onOutputTranscript(text: String) {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        lastAiBuffer = "$lastAiBuffer $text".trim().takeLast(240)
                    }
                }

                override fun onDisconnected(reason: String) {
                    scope.launch {
                        if (!userWantsActive) return@launch
                        commitTurnBuffers()
                        scheduleReconnect()
                    }
                }
            }
        )
    }

    private fun scheduleReconnect() {
        if (!userWantsActive) return
        reconnectJob?.cancel()
        audioRouter.flushPlayback()
        val delayMs = when (reconnectAttempt) {
            0 -> 1000L
            1 -> 2000L
            2 -> 4000L
            3 -> 8000L
            else -> 15000L
        }
        reconnectAttempt++
        _snapshot.value = _snapshot.value.copy(
            connectionState = ConnectionState.RECONNECTING,
            voiceState = VoiceState.IDLE
        )
        updateNotification("Reconnecting...")
        reconnectJob = scope.launch {
            delay(delayMs)
            if (userWantsActive) {
                openLiveSocket(isReconnect = true)
            }
        }
    }

    private fun toggleMute() {
        val nextMuted = !_snapshot.value.isMuted
        audioRouter.setMuted(nextMuted)
        val nextVoice = when {
            !userWantsActive -> VoiceState.IDLE
            nextMuted -> VoiceState.MUTED
            else -> VoiceState.LISTENING
        }
        _snapshot.value = _snapshot.value.copy(isMuted = nextMuted, voiceState = nextVoice)
        if (userWantsActive) {
            updateNotification(if (nextMuted) "Muted" else "Listening")
        }
    }

    private fun stopSession() {
        userWantsActive = false
        reconnectJob?.cancel()
        commitTurnBuffers()

        val savedUrl = MemoryStore.normalizeServerUrl(memoryStore.serverUrl)
        val turnsSnapshot = transcript.toList()
        val prevMemories = memoryStore.getMemories()

        // Immediately release live voice, socket, and audio hardware so UI stops instantly
        wsClient.sendEnd()
        wsClient.disconnect()
        audioRouter.stopCapture()
        audioRouter.stopPlayback()
        releaseWakeLock()

        _snapshot.value = _snapshot.value.copy(
            isActive = false,
            isMuted = false,
            connectionState = ConnectionState.OFFLINE,
            voiceState = VoiceState.IDLE,
            audioLevel = 0f
        )

        if (savedUrl.isNotEmpty() && turnsSnapshot.isNotEmpty()) {
            scope.launch {
                val updated = withTimeoutOrNull(4500L) {
                    wsClient.extractMemories(savedUrl, turnsSnapshot, prevMemories)
                }
                if (updated != null) {
                    memoryStore.saveMemories(updated)
                }
                if (!userWantsActive) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }
        } else {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    private fun commitTurnBuffers() {
        if (lastUserBuffer.isNotBlank()) {
            transcript.add(TranscriptTurn("user", lastUserBuffer))
            lastUserBuffer = ""
        }
        if (lastAiBuffer.isNotBlank()) {
            transcript.add(TranscriptTurn("ai", lastAiBuffer))
            lastAiBuffer = ""
        }
        if (transcript.size > 40) {
            transcript.subList(0, transcript.size - 40).clear()
        }
    }

    private fun registerNetworkMonitor() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        connectivityManager = cm
        val req = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (userWantsActive && _snapshot.value.connectionState == ConnectionState.RECONNECTING) {
                    scope.launch {
                        reconnectAttempt = 0
                        openLiveSocket(isReconnect = true)
                    }
                }
            }
        }
        networkCallback = cb
        cm.registerNetworkCallback(req, cb)
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "elizabeth:voice").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let {
            if (it.isHeld) it.release()
        }
        wakeLock = null
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "Elizabeth Voice",
                NotificationManager.IMPORTANCE_LOW
            )
        )
    }

    private fun updateNotification(statusText: String) {
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.notify(NOTIFICATION_ID, buildNotification(statusText))
    }

    private fun buildNotification(statusText: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val muteIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ElizabethVoiceService::class.java).setAction(ACTION_TOGGLE_MUTE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, ElizabethVoiceService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Elizabeth")
            .setContentText(statusText)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(0, if (_snapshot.value.isMuted) "Unmute" else "Mute", muteIntent)
            .addAction(0, "Stop", stopIntent)
            .build()
    }

    override fun onDestroy() {
        userWantsActive = false
        reconnectJob?.cancel()
        networkCallback?.let { runCatching { connectivityManager?.unregisterNetworkCallback(it) } }
        networkCallback = null
        wsClient.disconnect()
        audioRouter.release()
        releaseWakeLock()
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
