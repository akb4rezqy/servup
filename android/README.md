# Servup for Android

Native client (Kotlin, Jetpack Compose) for a Servup panel. Needs Android 8 or
newer. [Download the latest APK](https://github.com/akb4rezqy/servup/releases/latest).

The app ships without a panel address; enter yours on the login screen.
`http://` only works with a private IP address such as `192.168.1.10`.

## Build

`gradle assembleRelease` with JDK 17, Gradle 8.9 and the Android SDK. Without
the signing variables the APK is unsigned.

GitHub Actions builds every change on `main` and runs the app on Android 8 and
15 emulators against the mock panel in `ci/mock.js`. Raising `versionName` in
`app/build.gradle.kts` publishes a release after the tests pass.

A fork needs its own key: set the repository secrets `SIGNING_KEYSTORE_BASE64`
and `SIGNING_PASSWORD`, and replace the certificate fingerprint in
`.github/workflows/android.yml`.
