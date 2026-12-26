package com.linkai.companion

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import com.linkai.companion.data.AudioRoute
import com.linkai.companion.data.ElizabethUiState
import com.linkai.companion.data.MemoryStore
import com.linkai.companion.data.WhatsAppCallStatus
import com.linkai.companion.service.ElizabethVoiceService
import com.linkai.companion.service.WhatsAppCallDetectorService
import com.linkai.companion.ui.CompanionScreen

class MainActivity : ComponentActivity() {

    private val permTick = mutableIntStateOf(0)
    private var pendingStartAfterPerm = false

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        permTick.intValue++
        if (pendingStartAfterPerm && hasPermission(Manifest.permission.RECORD_AUDIO)) {
            pendingStartAfterPerm = false
            launchServiceAction(ElizabethVoiceService.ACTION_START, foreground = true)
        } else {
            pendingStartAfterPerm = false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
        )
        val store = MemoryStore(this)

        setContent {
            val tick = permTick.intValue
            val svc by ElizabethVoiceService.snapshot.collectAsState()
            val detectedWhatsAppCall by WhatsAppCallDetectorService.callState.collectAsState()

            var serverUrl by remember { mutableStateOf(store.serverUrl) }
            var userName by remember { mutableStateOf(store.userName) }
            var memoryCount by remember { mutableIntStateOf(store.getMemories().size) }
            var callDetectionEnabled by remember { mutableStateOf(store.callDetectionEnabled) }
            var openSettingsSignal by remember { mutableIntStateOf(0) }
            var settingsError by remember { mutableStateOf<String?>(null) }

            LaunchedEffect(svc.isActive) {
                memoryCount = store.getMemories().size
            }

            val hasMic = remember(tick) { hasPermission(Manifest.permission.RECORD_AUDIO) }
            val hasBt = remember(tick) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    hasPermission(Manifest.permission.BLUETOOTH_CONNECT)
                } else true
            }
            val hasNotif = remember(tick) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    hasPermission(Manifest.permission.POST_NOTIFICATIONS)
                } else true
            }
            val hasListenerAccess = remember(tick) {
                WhatsAppCallDetectorService.isNotificationAccessGranted(this)
            }

            val uiState = ElizabethUiState(
                serverUrl = serverUrl,
                userName = userName,
                memoryCount = memoryCount,
                isActive = svc.isActive,
                connectionState = svc.connectionState,
                voiceState = svc.voiceState,
                isMuted = svc.isMuted,
                activeRoute = svc.activeRoute,
                availableRoutes = svc.availableRoutes,
                bluetoothName = svc.bluetoothName,
                audioLevel = svc.audioLevel,
                hasMicPermission = hasMic,
                hasBluetoothPermission = hasBt,
                hasNotificationPermission = hasNotif,
                callDetectionEnabled = callDetectionEnabled,
                hasNotificationListenerAccess = hasListenerAccess,
                whatsAppCallStatus = if (callDetectionEnabled && hasListenerAccess) {
                    detectedWhatsAppCall
                } else {
                    WhatsAppCallStatus.NONE
                }
            )

            CompanionScreen(
                state = uiState,
                openSettingsSignal = openSettingsSignal,
                settingsError = settingsError,
                onToggleSession = {
                    if (svc.isActive) {
                        launchServiceAction(ElizabethVoiceService.ACTION_STOP)
                    } else if (MemoryStore.normalizeServerUrl(serverUrl).isEmpty()) {
                        settingsError = "Enter your HTTPS LINK-AI server URL to connect."
                        openSettingsSignal++
                    } else if (!hasMic) {
                        pendingStartAfterPerm = true
                        requestRuntimePermissions()
                    } else {
                        launchServiceAction(ElizabethVoiceService.ACTION_START, foreground = true)
                    }
                },
                onToggleMute = {
                    launchServiceAction(ElizabethVoiceService.ACTION_TOGGLE_MUTE)
                },
                onInterrupt = {
                    launchServiceAction(ElizabethVoiceService.ACTION_INTERRUPT)
                },
                onCycleRoute = {
                    val list = svc.availableRoutes.map { it.route }.ifEmpty {
                        listOf(AudioRoute.SPEAKER, AudioRoute.EARPIECE)
                    }
                    val idx = list.indexOf(svc.activeRoute)
                    val next = list[(idx + 1) % list.size]
                    val intent = Intent(this, ElizabethVoiceService::class.java).apply {
                        action = ElizabethVoiceService.ACTION_SET_ROUTE
                        putExtra("route", next.name)
                    }
                    startService(intent)
                },
                onSaveSettings = { url, name ->
                    val normalized = if (url.isBlank()) "" else MemoryStore.normalizeServerUrl(url)
                    if (url.isNotBlank() && normalized.isEmpty()) {
                        settingsError = "Use a valid HTTPS URL (e.g. https://link-ai.example.com)."
                        false
                    } else {
                        settingsError = null
                        store.serverUrl = normalized
                        store.userName = name
                        serverUrl = store.serverUrl
                        userName = store.userName
                        true
                    }
                },
                onClearMemories = {
                    store.clearMemories()
                    memoryCount = 0
                },
                onToggleCallDetection = { enabled ->
                    store.callDetectionEnabled = enabled
                    callDetectionEnabled = enabled
                    if (!enabled) {
                        WhatsAppCallDetectorService.clearDetectedState()
                    }
                },
                onOpenNotificationAccess = {
                    WhatsAppCallDetectorService.openNotificationAccessSettings(this)
                }
            )
        }
    }

    override fun onResume() {
        super.onResume()
        permTick.intValue++
    }

    private fun requestRuntimePermissions() {
        val perms = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                add(Manifest.permission.BLUETOOTH_CONNECT)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permissionLauncher.launch(perms.toTypedArray())
    }

    private fun launchServiceAction(action: String, foreground: Boolean = false) {
        val intent = Intent(this, ElizabethVoiceService::class.java).setAction(action)
        if (foreground) {
            ContextCompat.startForegroundService(this, intent)
        } else {
            startService(intent)
        }
    }

    private fun hasPermission(perm: String): Boolean {
        return ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED
    }
}
