package com.linkai.companion.audio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.linkai.companion.data.AudioRoute
import com.linkai.companion.data.AudioRouteOption
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Full-duplex audio engine for Elizabeth:
 * - 16kHz PCM16 mono capture with hardware AcousticEchoCanceler & NoiseSuppressor
 *   for smooth hands-free voice interruption (barge-in).
 * - 24kHz PCM16 mono playback with instant buffer flush when interrupted.
 * - Automatic Bluetooth headset / BLE Audio hot-plug detection and routing.
 */
class CompanionAudioRouter(
    private val context: Context,
    private val scope: CoroutineScope,
    private val onRoutesChanged: (List<AudioRouteOption>, String?) -> Unit,
    private val onLevelChanged: (Float) -> Unit
) {
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private var echoCanceler: AcousticEchoCanceler? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private var captureJob: Job? = null
    private var deviceCallback: AudioDeviceCallback? = null
    private var audioFocusRequest: AudioFocusRequest? = null

    @Volatile
    private var muted: Boolean = false
    private var currentRoute: AudioRoute = AudioRoute.SPEAKER

    companion object {
        const val CAPTURE_SAMPLE_RATE = 16000
        const val PLAYBACK_SAMPLE_RATE = 24000
        private const val CHUNK_SAMPLES = 960 // 60ms low-latency frames at 16kHz
    }

    fun startDeviceMonitoring() {
        refreshRoutes()
        if (deviceCallback != null) return
        val cb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                val routes = refreshRoutes()
                // Auto-switch smoothly when a Bluetooth headset connects mid-session
                if (routes.any { it.route == AudioRoute.BLUETOOTH } && currentRoute != AudioRoute.BLUETOOTH) {
                    applyRoute(AudioRoute.BLUETOOTH)
                }
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                val routes = refreshRoutes()
                if (routes.none { it.route == currentRoute }) {
                    val fallback = routes.firstOrNull { it.route == AudioRoute.WIRED }?.route
                        ?: AudioRoute.SPEAKER
                    applyRoute(fallback)
                }
            }
        }
        deviceCallback = cb
        audioManager.registerAudioDeviceCallback(cb, Handler(Looper.getMainLooper()))
    }

    fun stopDeviceMonitoring() {
        deviceCallback?.let {
            runCatching { audioManager.unregisterAudioDeviceCallback(it) }
            deviceCallback = null
        }
    }

    fun requestAudioFocus(): Boolean {
        if (audioFocusRequest != null) return true
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAcceptsDelayedFocusGain(false)
            .build()
        val granted = audioManager.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (granted) {
            audioFocusRequest = req
        }
        return granted
    }

    private fun abandonAudioFocus() {
        audioFocusRequest?.let {
            runCatching { audioManager.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
        }
    }

    fun refreshRoutes(): List<AudioRouteOption> {
        val options = mutableListOf<AudioRouteOption>()
        var btName: String? = null

        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val btDev = audioManager.availableCommunicationDevices.firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                        it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        it.type == AudioDeviceInfo.TYPE_HEARING_AID
                }
                if (btDev != null) {
                    btName = btDev.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Bluetooth"
                    options.add(AudioRouteOption(AudioRoute.BLUETOOTH, btName, btDev.id))
                }
            } catch (_: SecurityException) {
                // Permission not granted yet
            }
        } else {
            val btDev = outputs.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
            }
            if (btDev != null) {
                btName = btDev.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Bluetooth"
                options.add(AudioRouteOption(AudioRoute.BLUETOOTH, btName, btDev.id))
            }
        }

        val wiredDev = outputs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        if (wiredDev != null) {
            options.add(AudioRouteOption(AudioRoute.WIRED, "Headset", wiredDev.id))
        }

        options.add(AudioRouteOption(AudioRoute.SPEAKER, "Speaker"))
        options.add(AudioRouteOption(AudioRoute.EARPIECE, "Earpiece"))

        onRoutesChanged(options, btName)
        return options
    }

    fun applyRoute(route: AudioRoute) {
        currentRoute = route
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val comm = audioManager.availableCommunicationDevices
                val target = when (route) {
                    AudioRoute.BLUETOOTH -> comm.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_HEARING_AID
                    }
                    AudioRoute.WIRED -> comm.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
                    }
                    AudioRoute.SPEAKER -> comm.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                    }
                    AudioRoute.EARPIECE -> comm.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                    }
                }
                if (target != null) {
                    audioManager.setCommunicationDevice(target)
                } else {
                    audioManager.clearCommunicationDevice()
                }
            } catch (_: SecurityException) {
                // Fall back silently to default system route
            }
        } else {
            @Suppress("DEPRECATION")
            when (route) {
                AudioRoute.BLUETOOTH -> {
                    audioManager.isSpeakerphoneOn = false
                    audioManager.startBluetoothSco()
                    audioManager.isBluetoothScoOn = true
                }
                AudioRoute.SPEAKER -> {
                    audioManager.stopBluetoothSco()
                    audioManager.isBluetoothScoOn = false
                    audioManager.isSpeakerphoneOn = true
                }
                AudioRoute.WIRED, AudioRoute.EARPIECE -> {
                    audioManager.stopBluetoothSco()
                    audioManager.isBluetoothScoOn = false
                    audioManager.isSpeakerphoneOn = false
                }
            }
        }
    }

    fun setMuted(isMuted: Boolean) {
        muted = isMuted
        if (isMuted) {
            onLevelChanged(0f)
        }
    }

    fun startPlayback() {
        stopPlayback()
        val minBuf = AudioTrack.getMinBufferSize(
            PLAYBACK_SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(PLAYBACK_SAMPLE_RATE / 3)

        audioTrack = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(PLAYBACK_SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setBufferSizeInBytes(minBuf)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
            .also { it.play() }
    }

    fun enqueuePcm24k(base64Pcm: String) {
        val track = audioTrack ?: return
        try {
            val bytes = Base64.decode(base64Pcm, Base64.NO_WRAP)
            if (bytes.isNotEmpty() && track.playState == AudioTrack.PLAYSTATE_PLAYING) {
                val written = track.write(bytes, 0, bytes.size, AudioTrack.WRITE_NON_BLOCKING)
                if (written > 0) {
                    onLevelChanged(computeRmsLevel(bytes, written).coerceIn(0.18f, 1f))
                }
            }
        } catch (_: Exception) {
            // ignore malformed audio packet or disposed track
        }
    }

    /** Instant barge-in flush stops Elizabeth's playback within milliseconds. */
    fun flushPlayback() {
        audioTrack?.let {
            runCatching {
                if (it.playState == AudioTrack.PLAYSTATE_PLAYING) {
                    it.pause()
                    it.flush()
                    it.play()
                }
            }
        }
        onLevelChanged(0f)
    }

    fun stopPlayback() {
        audioTrack?.let {
            try {
                it.stop()
                it.release()
            } catch (_: Exception) {
                // ignore
            }
        }
        audioTrack = null
    }

    @SuppressLint("MissingPermission")
    fun startCapture(onAudioChunkBase64: (String) -> Unit): Boolean {
        stopCapture()
        val minBuf = AudioRecord.getMinBufferSize(
            CAPTURE_SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(CHUNK_SAMPLES * 4)

        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                CAPTURE_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf
            )
        } catch (_: Exception) {
            return false
        }

        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return false
        }

        if (AcousticEchoCanceler.isAvailable()) {
            echoCanceler = AcousticEchoCanceler.create(record.audioSessionId)?.apply {
                enabled = true
            }
        }
        if (NoiseSuppressor.isAvailable()) {
            noiseSuppressor = NoiseSuppressor.create(record.audioSessionId)?.apply {
                enabled = true
            }
        }

        audioRecord = record
        try {
            record.startRecording()
        } catch (_: IllegalStateException) {
            stopCapture()
            return false
        }

        captureJob = scope.launch(Dispatchers.IO) {
            val pcmBuf = ByteArray(CHUNK_SAMPLES * 2)
            while (isActive) {
                val read = runCatching { record.read(pcmBuf, 0, pcmBuf.size) }
                    .getOrDefault(AudioRecord.ERROR_INVALID_OPERATION)
                if (read < 0) {
                    // Stop loop cleanly if hardware mic becomes unavailable
                    break
                }
                if (read > 0 && !muted) {
                    val rms = computeRmsLevel(pcmBuf, read)
                    onLevelChanged(rms)
                    val encoded = Base64.encodeToString(pcmBuf, 0, read, Base64.NO_WRAP)
                    onAudioChunkBase64(encoded)
                }
            }
        }
        return true
    }

    private fun computeRmsLevel(bytes: ByteArray, length: Int): Float {
        var sumSq = 0.0
        var count = 0
        var i = 0
        while (i + 1 < length) {
            val sample = ((bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 0xFF)).toDouble()
            sumSq += sample * sample
            count++
            i += 2
        }
        if (count == 0) return 0f
        val rms = sqrt(sumSq / count) / 8500.0
        return min(1.0, rms).toFloat()
    }

    fun stopCapture() {
        captureJob?.cancel()
        captureJob = null
        runCatching { echoCanceler?.release() }
        echoCanceler = null
        runCatching { noiseSuppressor?.release() }
        noiseSuppressor = null
        audioRecord?.let {
            runCatching {
                if (it.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    it.stop()
                }
                it.release()
            }
        }
        audioRecord = null
    }

    fun release() {
        stopCapture()
        stopPlayback()
        stopDeviceMonitoring()
        abandonAudioFocus()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { audioManager.clearCommunicationDevice() }
        } else {
            @Suppress("DEPRECATION")
            runCatching {
                audioManager.stopBluetoothSco()
                audioManager.isBluetoothScoOn = false
                audioManager.isSpeakerphoneOn = false
            }
        }
        runCatching { audioManager.mode = AudioManager.MODE_NORMAL }
        onLevelChanged(0f)
    }
}
