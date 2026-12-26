package com.linkai.companion.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BluetoothAudio
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CallEnd
import androidx.compose.material.icons.rounded.Headset
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.PhoneInTalk
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.linkai.companion.BuildConfig
import com.linkai.companion.data.AudioRoute
import com.linkai.companion.data.ConnectionState
import com.linkai.companion.data.ElizabethUiState
import com.linkai.companion.data.VoiceState
import com.linkai.companion.data.WhatsAppCallStatus

private val BgBlack = Color(0xFF050408)
private val SurfaceDark = Color(0xFF100C1A)
private val PurpleCore = Color(0xFF8B5CF6)
private val PurpleGlow = Color(0xFFA855F7)
private val PurpleDeep = Color(0xFF2E1065)
private val SubtleBorder = Color(0x1EFFFFFF)
private val TextMuted = Color(0x88FFFFFF)
private val RedEnd = Color(0xFFEF4444)
private val GreenLive = Color(0xFF10B981)
private val AmberWarn = Color(0xFFF59E0B)

private val LinkAiDarkColorScheme = darkColorScheme(
    primary = PurpleCore,
    onPrimary = Color.White,
    secondary = PurpleGlow,
    onSecondary = Color.White,
    background = BgBlack,
    onBackground = Color.White,
    surface = SurfaceDark,
    onSurface = Color.White,
    surfaceVariant = Color(0xFF1A1429),
    onSurfaceVariant = TextMuted,
    outline = Color(0x33FFFFFF),
    error = RedEnd,
    onError = Color.White
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CompanionScreen(
    state: ElizabethUiState,
    openSettingsSignal: Int = 0,
    settingsError: String? = null,
    onToggleSession: () -> Unit,
    onToggleMute: () -> Unit,
    onInterrupt: () -> Unit,
    onCycleRoute: () -> Unit,
    onSaveSettings: (String, String) -> Boolean,
    onClearMemories: () -> Unit,
    onToggleCallDetection: (Boolean) -> Unit,
    onOpenNotificationAccess: () -> Unit
) {
    var showSettings by remember { mutableStateOf(false) }

    LaunchedEffect(openSettingsSignal) {
        if (openSettingsSignal > 0) {
            showSettings = true
        }
    }

    MaterialTheme(colorScheme = LinkAiDarkColorScheme) {

    val statusDotColor = when (state.connectionState) {
        ConnectionState.CONNECTED -> GreenLive
        ConnectionState.CONNECTING, ConnectionState.RECONNECTING -> AmberWarn
        ConnectionState.OFFLINE -> Color(0x55FFFFFF)
    }

    val connectionLabel = when (state.connectionState) {
        ConnectionState.CONNECTED -> "Connected"
        ConnectionState.CONNECTING -> "Connecting"
        ConnectionState.RECONNECTING -> "Reconnecting"
        ConnectionState.OFFLINE -> "Offline"
    }

    val voiceLabel = when {
        state.connectionState == ConnectionState.CONNECTING -> "Connecting"
        state.connectionState == ConnectionState.RECONNECTING -> "Reconnecting"
        !state.isActive -> "Tap to talk"
        state.voiceState == VoiceState.SPEAKING -> "Speaking"
        state.voiceState == VoiceState.MUTED -> "Muted"
        else -> "Listening"
    }

    val infinite = rememberInfiniteTransition(label = "orb")
    val idlePulse by infinite.animateFloat(
        initialValue = 0.96f,
        targetValue = 1.04f,
        animationSpec = infiniteRepeatable(
            animation = tween(2600, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulse"
    )
    val levelScale by animateFloatAsState(
        targetValue = if (state.isActive) 1f + state.audioLevel * 0.22f else idlePulse,
        animationSpec = tween(120),
        label = "level"
    )

    val routeIcon = when (state.activeRoute) {
        AudioRoute.BLUETOOTH -> Icons.Rounded.BluetoothAudio
        AudioRoute.WIRED -> Icons.Rounded.Headset
        AudioRoute.EARPIECE -> Icons.Rounded.PhoneInTalk
        AudioRoute.SPEAKER -> Icons.Rounded.VolumeUp
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF1A0F30), BgBlack),
                    radius = 900f
                )
            )
            .systemBarsPadding()
    ) {
        // Top Header + Optional WhatsApp Call Status Banner
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.TopCenter)
                .padding(horizontal = 24.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "ELIZABETH",
                        color = Color.White,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 2.4.sp
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(statusDotColor)
                        )
                        Text(
                            text = connectionLabel,
                            color = TextMuted,
                            fontSize = 12.sp
                        )
                    }
                }

                IconButton(
                    onClick = { showSettings = true },
                    modifier = Modifier
                        .size(42.dp)
                        .clip(CircleShape)
                        .background(Color.White.copy(alpha = 0.06f))
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Settings,
                        contentDescription = "Settings",
                        tint = Color.White.copy(alpha = 0.8f),
                        modifier = Modifier.size(20.dp)
                    )
                }
            }

            if (state.whatsAppCallStatus != WhatsAppCallStatus.NONE) {
                val isIncoming = state.whatsAppCallStatus == WhatsAppCallStatus.INCOMING
                val bannerColor = if (isIncoming) AmberWarn else GreenLive

                Surface(
                    color = bannerColor.copy(alpha = 0.14f),
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(
                            width = 1.dp,
                            color = bannerColor.copy(alpha = 0.4f),
                            shape = RoundedCornerShape(16.dp)
                        )
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            modifier = Modifier.weight(1f),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.PhoneInTalk,
                                contentDescription = null,
                                tint = bannerColor,
                                modifier = Modifier.size(20.dp)
                            )
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = if (isIncoming) {
                                        "INCOMING WHATSAPP CALL"
                                    } else {
                                        "WHATSAPP CALL ACTIVE"
                                    },
                                    color = Color.White,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    letterSpacing = 0.9.sp
                                )
                                Text(
                                    text = if (isIncoming) {
                                        "Answer in WhatsApp · Status only"
                                    } else {
                                        "Compatible mic mode · No call audio"
                                    },
                                    color = TextMuted,
                                    fontSize = 11.sp
                                )
                            }
                        }

                        if (!isIncoming) {
                            Spacer(modifier = Modifier.width(8.dp))
                            Button(
                                onClick = onToggleSession,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = if (state.isActive) RedEnd else PurpleCore
                                ),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.height(34.dp)
                            ) {
                                Icon(
                                    imageVector = if (state.isActive) Icons.Rounded.Stop else Icons.Rounded.PlayArrow,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(
                                    text = if (state.isActive) "STOP AI" else "START AI",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold
                                )
                            }
                        }
                    }
                }
            }
        }

        // Center Living Voice Orb (zero clutter, zero scroll)
        Column(
            modifier = Modifier.align(Alignment.Center),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(28.dp)
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(240.dp)
                    .clickable(
                        onClick = {
                            if (state.isActive && state.voiceState == VoiceState.SPEAKING) {
                                onInterrupt()
                            } else {
                                onToggleSession()
                            }
                        }
                    )
            ) {
                // Soft outer aura
                Box(
                    modifier = Modifier
                        .size(210.dp)
                        .scale(levelScale * if (state.isActive) 1.08f else 1f)
                        .clip(CircleShape)
                        .background(
                            Brush.radialGradient(
                                colors = listOf(
                                    (if (state.isMuted) Color(0xFF4B5563) else PurpleCore)
                                        .copy(alpha = if (state.isActive) 0.42f else 0.22f),
                                    Color.Transparent
                                )
                            )
                        )
                )

                // Core orb
                Box(
                    modifier = Modifier
                        .size(136.dp)
                        .scale(if (state.isActive) levelScale else idlePulse)
                        .clip(CircleShape)
                        .background(
                            Brush.linearGradient(
                                colors = if (state.isMuted) {
                                    listOf(Color(0xFF2B2834), Color(0xFF171520))
                                } else {
                                    listOf(PurpleGlow, PurpleCore, PurpleDeep)
                                }
                            )
                        )
                        .border(
                            width = 1.dp,
                            color = Color.White.copy(alpha = 0.22f),
                            shape = CircleShape
                        ),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (state.isMuted) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                        contentDescription = voiceLabel,
                        tint = Color.White,
                        modifier = Modifier.size(38.dp)
                    )
                }
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    text = voiceLabel,
                    color = Color.White,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Medium
                )
                Text(
                    text = state.bluetoothName
                        ?.takeIf { state.activeRoute == AudioRoute.BLUETOOTH }
                        ?: state.activeRoute.name.lowercase().replaceFirstChar { it.uppercase() },
                    color = TextMuted,
                    fontSize = 12.sp
                )
            }
        }

        // Bottom Minimal Control Dock
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.BottomCenter)
                .padding(horizontal = 32.dp, vertical = 34.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Mic Mute / Unmute
            IconButton(
                onClick = onToggleMute,
                enabled = state.isActive,
                modifier = Modifier
                    .size(58.dp)
                    .clip(CircleShape)
                    .background(
                        when {
                            !state.isActive -> Color.White.copy(alpha = 0.05f)
                            state.isMuted -> AmberWarn.copy(alpha = 0.25f)
                            else -> Color.White.copy(alpha = 0.1f)
                        }
                    )
                    .border(1.dp, SubtleBorder, CircleShape)
            ) {
                Icon(
                    imageVector = if (state.isMuted) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                    contentDescription = if (state.isMuted) "Unmute" else "Mute",
                    tint = if (state.isMuted) AmberWarn else Color.White,
                    modifier = Modifier.size(24.dp)
                )
            }

            // Primary Start / End Persistent Session Button
            IconButton(
                onClick = onToggleSession,
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(if (state.isActive) RedEnd else PurpleCore)
            ) {
                Icon(
                    imageVector = if (state.isActive) Icons.Rounded.CallEnd else Icons.Rounded.Call,
                    contentDescription = if (state.isActive) "Stop AI" else "Start AI",
                    tint = Color.White,
                    modifier = Modifier.size(30.dp)
                )
            }

            // Audio Route (Bluetooth / Speaker / Earpiece / Wired)
            IconButton(
                onClick = onCycleRoute,
                modifier = Modifier
                    .size(58.dp)
                    .clip(CircleShape)
                    .background(
                        if (state.activeRoute == AudioRoute.BLUETOOTH) {
                            PurpleCore.copy(alpha = 0.28f)
                        } else {
                            Color.White.copy(alpha = 0.1f)
                        }
                    )
                    .border(1.dp, SubtleBorder, CircleShape)
            ) {
                Icon(
                    imageVector = routeIcon,
                    contentDescription = "Audio Route",
                    tint = if (state.activeRoute == AudioRoute.BLUETOOTH) PurpleGlow else Color.White,
                    modifier = Modifier.size(24.dp)
                )
            }
        }
    }

    if (showSettings) {
        var urlDraft by remember(state.serverUrl) { mutableStateOf(state.serverUrl) }
        var nameDraft by remember(state.userName) { mutableStateOf(state.userName) }

        ModalBottomSheet(
            onDismissRequest = { showSettings = false },
            containerColor = SurfaceDark,
            contentColor = Color.White
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 22.dp)
                    .padding(bottom = 30.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text("Settings", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)

                OutlinedTextField(
                    value = urlDraft,
                    onValueChange = { urlDraft = it },
                    label = { Text("Server URL (HTTPS)") },
                    placeholder = { Text("https://your-linkai-domain.com") },
                    isError = !settingsError.isNullOrBlank(),
                    supportingText = if (!settingsError.isNullOrBlank()) {
                        { Text(settingsError, color = RedEnd, fontSize = 11.sp) }
                    } else null,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp)
                )

                OutlinedTextField(
                    value = nameDraft,
                    onValueChange = { nameDraft = it },
                    label = { Text("Your Name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp)
                )

                // Optional WhatsApp Call Detection (status only, transparent consent)
                Surface(
                    color = Color.White.copy(alpha = 0.04f),
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, SubtleBorder, RoundedCornerShape(14.dp))
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.NotificationsActive,
                                    contentDescription = null,
                                    tint = PurpleGlow,
                                    modifier = Modifier.size(18.dp)
                                )
                                Text(
                                    text = "WhatsApp Call Detection",
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                            Switch(
                                checked = state.callDetectionEnabled,
                                onCheckedChange = onToggleCallDetection,
                                colors = SwitchDefaults.colors(
                                    checkedThumbColor = Color.White,
                                    checkedTrackColor = PurpleCore
                                )
                            )
                        }

                        Text(
                            text = "Optional. Detects incoming and active WhatsApp call status only—never reads private messages or grants call audio access.",
                            color = TextMuted,
                            fontSize = 11.sp,
                            lineHeight = 15.sp
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = if (state.hasNotificationListenerAccess) {
                                    "Notification access: Granted"
                                } else {
                                    "Notification access: Off"
                                },
                                color = if (state.hasNotificationListenerAccess) GreenLive else AmberWarn,
                                fontSize = 12.sp
                            )
                            TextButton(onClick = onOpenNotificationAccess) {
                                Text(
                                    text = if (state.hasNotificationListenerAccess) "Manage" else "Allow",
                                    color = PurpleGlow,
                                    fontSize = 12.sp
                                )
                            }
                        }

                        Text(
                            text = "Android blocks direct third-party WhatsApp call audio capture and mic injection. START AI uses compatible mic/speaker routing with your consent.",
                            color = Color.White.copy(alpha = 0.48f),
                            fontSize = 10.sp,
                            lineHeight = 14.sp
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "Memories saved: ${state.memoryCount}",
                        color = TextMuted,
                        fontSize = 13.sp
                    )
                    if (state.memoryCount > 0) {
                        TextButton(onClick = onClearMemories) {
                            Text("Clear", color = RedEnd, fontSize = 13.sp)
                        }
                    }
                }

                Button(
                    onClick = {
                        if (onSaveSettings(urlDraft.trim(), nameDraft.trim())) {
                            showSettings = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = PurpleCore),
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                ) {
                    Text("Save", fontWeight = FontWeight.SemiBold)
                }

                Text(
                    text = "Version ${BuildConfig.VERSION_NAME} · ${BuildConfig.APPLICATION_ID}",
                    color = Color.White.copy(alpha = 0.36f),
                    fontSize = 11.sp,
                    modifier = Modifier.align(Alignment.CenterHorizontally)
                )
            }
        }
    }
    }
}
