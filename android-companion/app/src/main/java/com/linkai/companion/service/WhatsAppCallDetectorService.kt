package com.linkai.companion.service

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.linkai.companion.data.MemoryStore
import com.linkai.companion.data.WhatsAppCallStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Optional, privacy-preserving NotificationListenerService that detects only
 * incoming and ongoing WhatsApp voice/video call status indicators.
 *
 * Strict privacy & OS compliance guarantees:
 * - Never reads message bodies, chat histories, EXTRA_MESSAGES, or contact text.
 * - Never logs, persists, or transmits caller identities or notification details.
 * - Runs only when the user explicitly enables WhatsApp Call Detection in Settings
 *   AND grants Android Notification Access.
 * - Notification access is NOT audio access; this service never taps or injects audio.
 */
class WhatsAppCallDetectorService : NotificationListenerService() {

    private val callKeys = LinkedHashMap<String, WhatsAppCallStatus>()

    override fun onListenerConnected() {
        super.onListenerConnected()
        if (!isEnabledByUser()) {
            resetState()
            return
        }
        rescanActiveNotifications()
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        resetState()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (!isEnabledByUser()) {
            resetState()
            return
        }
        if (sbn.packageName !in WHATSAPP_PACKAGES) return

        val detected = classifyCallNotification(sbn.notification)
        if (detected == WhatsAppCallStatus.NONE) {
            if (callKeys.remove(sbn.key) != null) {
                publishAggregateState()
            }
            return
        }

        callKeys[sbn.key] = detected
        publishAggregateState()
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (callKeys.remove(sbn.key) != null) {
            publishAggregateState()
        }
    }

    private fun rescanActiveNotifications() {
        callKeys.clear()
        val active = runCatching { activeNotifications }.getOrNull() ?: emptyArray()
        for (sbn in active) {
            if (sbn.packageName !in WHATSAPP_PACKAGES) continue
            val detected = classifyCallNotification(sbn.notification)
            if (detected != WhatsAppCallStatus.NONE) {
                callKeys[sbn.key] = detected
            }
        }
        publishAggregateState()
    }

    /**
     * Inspects strictly structural notification metadata (category, ongoing flag,
     * chronometer, high-priority full-screen intent, and action presence) — never
     * private message contents or chat text.
     */
    private fun classifyCallNotification(notification: Notification?): WhatsAppCallStatus {
        if (notification == null) return WhatsAppCallStatus.NONE

        val isCallCategory = notification.category == Notification.CATEGORY_CALL
        val isOngoing = (notification.flags and Notification.FLAG_ONGOING_EVENT) != 0
        val hasFullScreenIntent = notification.fullScreenIntent != null
        val hasChronometer = notification.extras?.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER, false) == true
        val hasCallStyle = android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S &&
            notification.extras?.getString(Notification.EXTRA_TEMPLATE) == "android.app.Notification\$CallStyle"
        val callType = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            notification.extras?.getInt(Notification.EXTRA_CALL_TYPE, -1) ?: -1
        } else {
            -1
        }

        // Ignore all non-call notifications (messages, media, backups, group alerts)
        if (!isCallCategory && !hasCallStyle) {
            return WhatsAppCallStatus.NONE
        }

        // Android 12+ CallStyle extra values: 1 = incoming, 2 = ongoing
        if (callType == 1) {
            return WhatsAppCallStatus.INCOMING
        }
        if (callType == 2) {
            return WhatsAppCallStatus.ACTIVE
        }

        // Ongoing timer / active call indicator
        if (isOngoing && hasChronometer) {
            return WhatsAppCallStatus.ACTIVE
        }

        // Incoming ringing calls generally expose a full-screen incoming intent
        if (hasFullScreenIntent) {
            return WhatsAppCallStatus.INCOMING
        }

        if (isOngoing) {
            return WhatsAppCallStatus.ACTIVE
        }

        return WhatsAppCallStatus.INCOMING
    }

    private fun publishAggregateState() {
        val next = when {
            callKeys.values.any { it == WhatsAppCallStatus.ACTIVE } -> WhatsAppCallStatus.ACTIVE
            callKeys.values.any { it == WhatsAppCallStatus.INCOMING } -> WhatsAppCallStatus.INCOMING
            else -> WhatsAppCallStatus.NONE
        }
        _callState.value = next
    }

    private fun isEnabledByUser(): Boolean {
        return runCatching { MemoryStore(applicationContext).callDetectionEnabled }
            .getOrDefault(false)
    }

    private fun resetState() {
        callKeys.clear()
        _callState.value = WhatsAppCallStatus.NONE
    }

    companion object {
        private val WHATSAPP_PACKAGES = setOf(
            "com.whatsapp",
            "com.whatsapp.w4b"
        )

        private val _callState = MutableStateFlow(WhatsAppCallStatus.NONE)
        val callState: StateFlow<WhatsAppCallStatus> = _callState.asStateFlow()

        fun clearDetectedState() {
            _callState.value = WhatsAppCallStatus.NONE
        }

        fun isNotificationAccessGranted(context: Context): Boolean {
            val enabled = Settings.Secure.getString(
                context.contentResolver,
                "enabled_notification_listeners"
            ) ?: return false
            val component = ComponentName(context, WhatsAppCallDetectorService::class.java)
            return enabled.split(":").any { entry ->
                ComponentName.unflattenFromString(entry)?.equals(component) == true
            }
        }

        fun openNotificationAccessSettings(context: Context) {
            val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { context.startActivity(intent) }
        }
    }
}
