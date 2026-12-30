# Teach & Earn for Android

This is an open-source Android WebView client for the official Teach & Earn service. It is kept in a separate `mobile/` project and does not change the website backend, database, checkout, or hosting configuration.

## Build a debug APK

Requirements: JDK 17 and Android SDK platform/build tools 35. The GitHub Actions workflow installs these automatically.

From this directory:

```sh
gradle assembleDebug
```

APK output: `app/build/outputs/apk/debug/app-debug.apk`.

## Online and offline behavior

The app loads the official HTTPS website and uses its secure server-side authentication and account data. When internet is unavailable, the Android shell provides a local notes area backed by private app storage. Notes remain on this device and are not uploaded or synchronised.

Login, registration, marketplace, account data, live classes, chat, notifications that require the server, and payments require internet. Downloaded course/lesson content is not yet available offline; that needs a separate authenticated download-and-sync feature and must be designed so private learner/tuitor data is not exposed.

The website also has a service-worker offline fallback for supported browsers. On iPhone, users can add the website to their Home Screen from Safari to open it like an app. iOS does not install Android APK files; a native iOS app would be a separate project.

## Security and distribution

- HTTPS only; cleartext traffic and mixed content are disabled.
- Only the official Teach & Earn host is kept inside the app. Other web links are opened by Android.
- Android backup is disabled to reduce accidental exposure of app data.
- No database credentials, payment secrets, or privileged API keys are embedded in the app.
- The debug APK is for testing. A public release must use a dedicated release key held outside this repository. Never commit a keystore or its password.
- The project is independent of Google Play and can be distributed directly as an APK.
