package com.linkai.companion.data

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray

/**
 * Encrypted on-device persistence for Elizabeth's server URL, caller name,
 * audio route preference, and extracted long-term memories.
 */
class MemoryStore(context: Context) {

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "elizabeth_companion_prefs",
        MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_SERVER_URL, value.trim().trimEnd('/')).apply()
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

    fun clearMemories() {
        prefs.edit().remove(KEY_MEMORIES).apply()
    }

    companion object {
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_MEMORIES = "user_memories"
        private const val KEY_ROUTE = "preferred_route"
    }
}
