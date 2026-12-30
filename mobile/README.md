# Teach & Earn for Android

This is an Android WebView client for the official Teach & Earn service. It is kept in a separate `mobile/` project and does not change the website backend, database, checkout, or hosting configuration.

## Build a debug APK

Requirements: JDK 17 and Android SDK platform/build tools 35. GitHub Actions installs these automatically.

From this directory:

```sh
gradle assembleDebug
```

APK output: `app/build/outputs/apk/debug/app-debug.apk`.

## Online and offline behavior

When internet is unavailable, the Android app displays an offline learning screen containing a built-in beginner Swahili lesson on greetings and introductions, plus private notes stored on the device. Notes remain on this device and are not uploaded or synchronised.

The website offline fallback provides the same starter lesson and local notes in supported browsers. Its service worker caches only the offline shell and static assets. Authenticated API responses and private account data are deliberately excluded from caching.

This is a starter offline lesson, not a full offline copy of the learner's account or course library. Personalised course materials, lesson progress sync, marketplace, login, live classes, chat, server notifications and payments still require internet. A secure authenticated lesson-download and sync system remains future work; it must check access rights and avoid exposing private learner/tuitor data.

On iPhone, users can add the website to their Home Screen from Safari to open it like an app. iOS does not install Android APK files; a native iOS app would be a separate project.

## Security and distribution

- HTTPS only; cleartext traffic and mixed content are disabled.
- Only the official Teach & Earn host is kept inside the app. Other web links are opened by Android.
- Android backup is disabled to reduce accidental exposure of app data.
- No database credentials, payment secrets, or privileged API keys are embedded in the app.
- The debug APK is for testing. A public release must use a dedicated release key held outside this repository. Never commit a keystore or its password.
- The project is independent of Google Play and can be distributed directly as an APK.
