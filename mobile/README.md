# GradeWise on Android and iOS

Both apps ship the GradeWise sample workspace with its rubric, answer paper, PDF renderer, and simulated grading responses. Open the synthetic paper, evaluate it, inspect the marks and source breakdown, and use the operating system to save or share its corrected PDF. Samples reset on a fresh launch. The school workspace and live AI remain available in the Firebase-hosted web app.

The mobile apps work offline from first launch. The mobile build reads no Firebase environment settings and uses no Firebase or Google Cloud resources. [Mobile builds on GitHub](https://github.com/joinarun/gradewise-hybrid-ai/releases/tag/mobile-v0.1.0)

## Prepare the bundle

Use Node.js 22.13 or later, or Node.js 24 LTS. Run these commands from the repository root.

```sh
npm ci
npm run build:mobile
```

Both native projects package the generated `dist-mobile/` directory. Run `npm run build:mobile` again after changing the shared workspace.

## Android

Install Android Studio or the Android SDK command-line tools, Android SDK Platform 36, Android SDK Build Tools 35.0.0, and JDK 17. The app targets Android devices and emulators on API 26 or later. Use a current Android System WebView with AndroidX WebKit message listener support for the system PDF picker.

Set `ANDROID_HOME` to your SDK directory or configure it with Android Studio. Build and install from the repository root.

```sh
cd mobile/android
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Launch **GradeWise**, open **Biology practice assessment**, and open the sample paper. After evaluating it, choose **Corrected PDF** to save with Android Files. The debug APK in the GitHub release can also be installed with `adb install -r`.

## iOS

Install Xcode with an iOS Simulator runtime. On macOS, open `mobile/ios/GradeWise.xcodeproj` and run the **GradeWise** scheme on a simulator, or build from the repository root.

```sh
xcodebuild -project mobile/ios/GradeWise.xcodeproj -scheme GradeWise \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath mobile/ios/build CODE_SIGNING_ALLOWED=NO build
```

Start an iPhone simulator, then install and launch the app. The release ZIP contains the Apple Silicon simulator app and can be installed with the same commands from its extracted directory.

```sh
xcrun simctl install booted mobile/ios/build/Build/Products/Debug-iphonesimulator/GradeWise.app
xcrun simctl launch booted com.gradewisehybrid.ios
```

Choose **Corrected PDF** to open the iOS share sheet. The simulator builds need iOS 17 or later. A physical-device build requires local Xcode signing with your Apple development team.

## Verify locally

On Android, launch with airplane mode enabled. On either platform, open the sample paper, choose **Evaluate paper**, and confirm the scan loads, the paper finalizes, and the system PDF action opens. The iOS project includes an `OfflineWorkspaceTests` simulator test for the same flow.
