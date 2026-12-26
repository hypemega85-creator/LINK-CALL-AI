# LINK-AI Android Companion ProGuard / R8 release rules
-keep class com.linkai.companion.data.** { *; }
-keep class com.linkai.companion.service.** { *; }

# Keep AndroidX Security / Tink crypto classes used by EncryptedSharedPreferences
-keep class androidx.security.crypto.** { *; }
-keep class com.google.crypto.tink.** { *; }
-dontwarn com.google.crypto.tink.**

# Keep OkHttp WebSocket reflection helpers
-dontwarn okhttp3.**
-dontwarn okio.**
-keepattributes Signature, InnerClasses, EnclosingMethod
-keepattributes *Annotation*

# Keep Kotlin Coroutines
-dontwarn kotlinx.coroutines.**
