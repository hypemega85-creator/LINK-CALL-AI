# Elizabeth — LINK-AI Android Companion

Native Kotlin + Jetpack Compose voice assistant (`com.linkai.companion`, `minSdk 29`, `targetSdk 35`) powered by Elizabeth's live voice (`en-us-tavi`), personality, and encrypted on-device memory.

## Features
- Persistent background listening via typed foreground service (`microphone|mediaPlayback`, `RECORD_AUDIO`, `POST_NOTIFICATIONS`, `BLUETOOTH_CONNECT`)
- Full-duplex two-way conversations over `wss://<server>/live` with `AudioFocus`, hardware echo cancellation, and noise suppression
- Instant voice interruption (barge-in) and tap-to-interrupt voice orb
- Bluetooth headset / BLE Audio, wired headset, speaker, and earpiece routing with hot-plug support
- Automatic reconnection with exponential backoff and live session resumption handles
- Encrypted on-device memory persistence (`/api/memory/extract`)
- Optional `WhatsAppCallDetectorService` (`NotificationListenerService`): detects incoming and active WhatsApp call status only without reading private messages. Off by default and transparently controlled in Settings.
- Branded adaptive app icon and Android 12+ splash screen (`#050408` / `#8B5CF6`)

## Android Audio Limitations
Notification access detects call status only and does **not** grant access to WhatsApp call audio. Standard non-rooted Android blocks direct `AudioPlaybackCapture` for `USAGE_VOICE_COMMUNICATION` and restricts `MODIFY_AUDIO_ROUTING` to system apps, so direct WhatsApp audio capture and mic injection are not attempted.

## GitHub Actions Release APK & Signing
Workflow: `.github/workflows/android-release.yml` (`Build Android Companion APK`)

Required repository secrets (**Settings → Secrets and variables → Actions**):
- `ANDROID_KEYSTORE_BASE64`: Base64-encoded `.jks` release keystore (`base64 -w0 release.jks`)
- `KEYSTORE_PASSWORD`: Keystore password
- `KEY_ALIAS`: Signing key alias inside the keystore
- `KEY_PASSWORD`: Signing key password
- `LINKAI_SERVER_URL` *(optional)*: Default HTTPS production backend URL baked into `BuildConfig.DEFAULT_SERVER_URL`

Artifact location after a successful run:
**GitHub Actions → Build Android Companion APK → Artifacts → `link-ai-android-companion-apk`**
Contains `app-release.apk` (when all 4 signing secrets are configured, package `com.linkai.companion`) or `app-debug.apk` (when secrets are absent, signed with the standard Android debug key, package `com.linkai.companion.debug`) plus `SHA256SUMS.txt`.

## Build Locally (Android Studio / Gradle)
1. Open `/android-companion` in Android Studio Ladybug+ (JDK 17, Android SDK 35, Gradle 8.10.2).
2. Run a debug build: `gradle assembleDebug` (or install via Android Studio Run).
3. Run a signed release build:
   ```bash
   export KEYSTORE_PATH=/path/to/release.jks
   export KEYSTORE_PASSWORD="..."
   export KEY_ALIAS="..."
   export KEY_PASSWORD="..."
   export LINKAI_SERVER_URL="https://your-linkai-domain.com"
   gradle assembleRelease
   ```
4. Output APK: `android-companion/app/build/outputs/apk/release/app-release.apk`
