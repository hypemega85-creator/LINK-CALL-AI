package com.linkai.companion.audio

/**
 * Prepared abstraction for future user-consented, Android-compliant call audio routing.
 *
 * Android OS restrictions on standard non-rooted devices:
 * - AudioPlaybackCapture blocks AudioAttributes.USAGE_VOICE_COMMUNICATION
 *   (third-party apps cannot tap raw WhatsApp caller downlink).
 * - MODIFY_AUDIO_ROUTING is reserved for privileged system apps
 *   (third-party apps cannot inject audio into WhatsApp's microphone uplink).
 * - Concurrent microphone capture while WhatsApp holds MODE_IN_COMMUNICATION
 *   may be silenced or restricted depending on Android version and device OEM.
 *
 * Notification detection NEVER grants audio access.
 */
enum class CompatibleAudioBridgeMode {
    DISABLED,
    SPEAKERPHONE_MIC_FALLBACK,
    BLUETOOTH_HANDSET_ROUTE,
    EXTERNAL_LOOPBACK
}

data class AudioBridgeCapabilities(
    val directCallDownlinkCaptureSupported: Boolean = false,
    val directCallUplinkInjectionSupported: Boolean = false,
    val notificationAccessGrantsAudio: Boolean = false,
    val availableModes: List<CompatibleAudioBridgeMode> = listOf(
        CompatibleAudioBridgeMode.SPEAKERPHONE_MIC_FALLBACK,
        CompatibleAudioBridgeMode.BLUETOOTH_HANDSET_ROUTE,
        CompatibleAudioBridgeMode.EXTERNAL_LOOPBACK
    ),
    val limitationSummary: String =
        "Android OS blocks direct WhatsApp call audio capture and mic injection. " +
            "Only user-consented speakerphone, Bluetooth, or external audio routing is compatible."
)

interface CompatibleCallAudioBridge {
    fun getCapabilities(): AudioBridgeCapabilities
    fun getActiveMode(): CompatibleAudioBridgeMode
    fun setMode(mode: CompatibleAudioBridgeMode)
}

class DefaultCompatibleCallAudioBridge : CompatibleCallAudioBridge {
    private var activeMode: CompatibleAudioBridgeMode = CompatibleAudioBridgeMode.DISABLED

    override fun getCapabilities(): AudioBridgeCapabilities = AudioBridgeCapabilities()

    override fun getActiveMode(): CompatibleAudioBridgeMode = activeMode

    override fun setMode(mode: CompatibleAudioBridgeMode) {
        activeMode = mode
    }
}
