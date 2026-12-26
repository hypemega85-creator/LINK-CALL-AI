# LINK-AI Production Deployment Guide

## Architecture
LINK-AI consists of two parts:
1. **Web App / PWA** (React + Vite + Tailwind + Workbox service worker)
2. **Persistent Node.js Backend** (`server.ts` — Express REST API + stateful `/live` and `/assistant-ws` WebSockets + Gemini Live voice engine)

> **Important Vercel note:** Vercel hosts static/serverless web apps and does **not** run long-lived stateful WebSocket servers. For a complete production deployment with Vercel, host the frontend on Vercel and the persistent backend (`Dockerfile`) on Cloud Run, Railway, Render, or Fly.io.

---

## 1. Deploy the Persistent Backend (Docker)
Build and deploy the included `/Dockerfile` to Cloud Run, Railway, Render, or Fly.io with these environment variables:
- `GEMINI_API_KEY` — required server-side Gemini API key (never exposed to browser)
- `APP_URL` — public HTTPS URL of the app
- `PORT` — `3000` (default)
- `ALLOWED_ORIGINS` — comma-separated frontend origins allowed to call the backend (e.g., `https://your-app.vercel.app`)

Confirm health at `GET https://<backend-url>/api/health` (`{ "ok": true, "configured": true }`).

---

## 2. Deploy the Frontend on Vercel
1. Import the repository into Vercel (`vercel.json` is preconfigured).
2. Set the build environment variable:
   - `VITE_BACKEND_URL` — `https://<backend-url>` (leave blank only if serving frontend and backend from the same origin)
3. Deploy. Vercel serves the SPA, security headers, icons, manifest, service worker, and `/offline.html`.

---

## 3. Build & Sign the Android Companion APK (GitHub Actions)
The reproducible workflow `.github/workflows/android-release.yml` builds `com.linkai.companion` using JDK 17, Android SDK 35, and Gradle 8.10.2.

### Optional Release Signing Secrets (GitHub → Settings → Secrets → Actions)
- `ANDROID_KEYSTORE_BASE64` — base64-encoded `.jks` release keystore (`base64 -w 0 release.jks`)
- `KEYSTORE_PASSWORD` — keystore password
- `KEY_ALIAS` — signing key alias
- `KEY_PASSWORD` — key password
- `LINKAI_SERVER_URL` — optional default HTTPS backend URL baked into `BuildConfig.DEFAULT_SERVER_URL`

When all signing secrets are configured, the workflow signs the release APK (V1/V2/V3), verifies it with `apksigner verify`, and uploads both the APK and `SHA256SUMS.txt`. If signing secrets are omitted, it produces an unsigned release APK for testing.

### Local Build in Android Studio
Open `/android-companion` in Android Studio Ladybug+ (JDK 17, Android SDK 35) and run `gradle assembleDebug` or `gradle assembleRelease`.
