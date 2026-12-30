# Teach & Earn for Android

This is an open-source Android WebView client for the official Teach & Earn service. It is kept in a separate `mobile/` project and does not change the website backend, database, checkout, or hosting configuration.

## Build a debug APK

Requirements: JDK 17 and Android SDK platform/build tools 35. The GitHub Actions workflow installs these automatically.

From this directory:

```sh
gradle assembleDebug
```

APK output:

```
app/build/outputs/apk/debug/app-debug.apk
```

The app loads the official HTTPS website and uses the existing secure server-side authentication and account data. Internet access is required. The app does not contain database credentials, payment secrets, or privileged API keys.

## Current implementation

The current APK is a secure Android container for the official web service. The native shell handles navigation, connectivity errors and image picking; the learning, classroom, account and checkout logic remains on the website backend.

## Security and distribution

- HTTPS only; cleartext traffic and mixed content are disabled.
- Only the official Teach & Earn host is kept inside the app. Other web links are opened by Android.
- Android backup is disabled to reduce accidental exposure of app data.
- The debug APK is for testing. A public release should be signed with a dedicated release key held outside this repository (for example, GitHub Actions secrets). Never commit a keystore or its password.
- The project is independent of Google Play and can be distributed directly as an APK.

## Build automation

Every change to this mobile project can trigger the GitHub Actions workflow at `.github/workflows/android-apk.yml`. A successful run uploads a downloadable debug APK artifact for 30 days. The artifact is unsigned for public testing; production distribution should use a separately managed signing key.

## Website availability

The Android client is a separate project. Changes here do not deploy or modify the production website.
