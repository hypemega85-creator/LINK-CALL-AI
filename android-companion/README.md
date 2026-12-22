# Elizabeth — Native Android Companion

Clean, persistent Kotlin + Jetpack Compose voice assistant powered by Elizabeth's live voice (`en-us-tavi`), personality, and memory.

## Features
- Persistent background listening via foreground service (`RECORD_AUDIO`, `POST_NOTIFICATIONS`, `BLUETOOTH_CONNECT`)
- Full-duplex two-way conversations over `/live` with hardware echo cancellation and noise suppression
- Instant voice interruption (barge-in) and tap-to-interrupt orb
- Bluetooth headset / BLE Audio, wired headset, speaker, and earpiece routing with hot-plug support
- Automatic reconnection with session resumption handles across network changes
- Encrypted on-device memory persistence (`/api/memory/extract`)

## Build in Android Studio
1. Open `/android-companion` in Android Studio Ladybug+ (JDK 17, Android SDK 35).
2. Build and install via `./gradlew assembleDebug`.
3. Tap **Settings**, enter your LINK-AI server URL and name, then tap the orb to talk.
