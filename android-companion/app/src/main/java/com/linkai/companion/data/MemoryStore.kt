package com.linkai.companion.data

import android.content.Context
import android.net.Uri
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.linkai.companion.BuildConfig
import org.json.JSONArray

/**
 * Encrypted on-device persistence for Elizabeth's server URL, caller name,
 * audio route preference, and extracted long-term memories.
 */
class MemoryStore(context: Context) {

    private val prefs = createEncryptedPrefs(context)

    private fun createEncryptedPrefs(context: Context) = try {
        buildEncryptedPrefs(context)
    } catch (_: Exception) {
        // Recover cleanly if the Android Keystore key was invalidated on reinstall/restore
        runCatching { context.deleteSharedPreferences(PREFS_NAME) }
        buildEncryptedPrefs(context)
    }

    private fun buildEncryptedPrefs(context: Context) = EncryptedSharedPreferences.create(
        context,
        PREFS_NAME,
        MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    var serverUrl: String
        get() {
            val saved = prefs.getString(KEY_SERVER_URL, null)
                ?.takeIf { it.isNotBlank() }
                ?: BuildConfig.DEFAULT_SERVER_URL
            return normalizeServerUrl(saved)
        }
        set(value) {
            val normalized = normalizeServerUrl(value)
            prefs.edit().putString(KEY_SERVER_URL, normalized).apply()
        }

    var userName: String
        get() = prefs.getString(KEY_USER_NAME, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_USER_NAME, value.trim()).apply()
        }

    var preferredRoute: AudioRoute
        get() = runCatching {
            AudioRoute.valueOf(prefs.getString(KEY_ROUTE, AudioRoute.SPEAKER.name) ?: AudioRoute.SPEAKER.name)
        }.getOrDefault(AudioRoute.SPEAKER)
        set(value) {
            prefs.edit().putString(KEY_ROUTE, value.name).apply()
        }

    fun getMemories(): List<String> {
        val raw = prefs.getString(KEY_MEMORIES, null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotBlank() }
        }.getOrDefault(emptyList())
    }

    fun saveMemories(memories: List<String>) {
        val arr = JSONArray()
        memories.take(18).forEach { arr.put(it) }
        prefs.edit().putString(KEY_MEMORIES, arr.toString()).apply()
    }

    var callDetectionEnabled: Boolean
        get() = prefs.getBoolean(KEY_CALL_DETECTION_ENABLED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_CALL_DETECTION_ENABLED, value).apply()
        }

    fun clearMemories() {
        prefs.edit().remove(KEY_MEMORIES).apply()
    }

    companion object {
        private const val PREFS_NAME = "elizabeth_companion_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_MEMORIES = "user_memories"
        private const val KEY_ROUTE = "preferred_route"
        private const val KEY_CALL_DETECTION_ENABLED = "call_detection_enabled"

        /**
         * Normalizes user-supplied server URLs to HTTPS origin format.
         * Returns "" if blank, non-HTTPS, or missing a valid host.
         */
        fun normalizeServerUrl(raw: String): String {
            val trimmed = raw.trim().trimEnd('/')
            if (trimmed.isEmpty()) return ""
            if (trimmed.startsWith("http://", ignoreCase = true)) return ""
            val withScheme = if (trimmed.startsWith("https://", ignoreCase = true)) {
                "https://" + trimmed.substring(8)
            } else {
                "https://$trimmed"
            }
            val parsed = runCatching { Uri.parse(withScheme) }.getOrNull() ?: return ""
            val host = parsed.host?.trim().orEmpty()
            if (parsed.scheme != "https" || host.isEmpty() || !host.contains('.')) {
                return ""
            }
            return withScheme.trimEnd('/')
        }
    }
}
