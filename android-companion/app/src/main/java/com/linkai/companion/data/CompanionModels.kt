package com.linkai.companion.data

enum class ConnectionState {
    OFFLINE,
    CONNECTING,
    CONNECTED,
    RECONNECTING
}

enum class VoiceState {
    IDLE,
    LISTENING,
    SPEAKING,
    MUTED
}

enum class AudioRoute {
    SPEAKER,
    EARPIECE,
    BLUETOOTH,
    WIRED
}

data class AudioRouteOption(
    val route: AudioRoute,
    val label: String,
    val deviceId: Int? = null
)

data class TranscriptTurn(
    val speaker: String, // "user" | "ai"
    val text: String
)

enum class WhatsAppCallStatus {
    NONE,
    INCOMING,
    ACTIVE
}

data class ElizabethUiState(
    val serverUrl: String = "",
    val userName: String = "",
    val memoryCount: Int = 0,
    val isActive: Boolean = false,
    val connectionState: ConnectionState = ConnectionState.OFFLINE,
    val voiceState: VoiceState = VoiceState.IDLE,
    val isMuted: Boolean = false,
    val activeRoute: AudioRoute = AudioRoute.SPEAKER,
    val availableRoutes: List<AudioRouteOption> = emptyList(),
    val bluetoothName: String? = null,
    val audioLevel: Float = 0f,
    val hasMicPermission: Boolean = false,
    val hasBluetoothPermission: Boolean = false,
    val hasNotificationPermission: Boolean = false,
    val callDetectionEnabled: Boolean = false,
    val hasNotificationListenerAccess: Boolean = false,
    val whatsAppCallStatus: WhatsAppCallStatus = WhatsAppCallStatus.NONE,
    val statusHint: String = "Tap to talk"
)
