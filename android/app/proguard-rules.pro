# ASCEND app ProGuard/R8 rules (release builds, AND-13).
#
# Capacitor core ships consumer rules (verified in
# node_modules/@capacitor/android/capacitor/proguard-rules.pro) that
# keep every Plugin subclass and @PluginMethod/@PermissionCallback
# method, which covers @capacitor/app, @capacitor/local-notifications
# and @capacitor-community/speech-recognition. The rules below are
# belt-and-braces for this app's own plugin and for readable crash
# reports. UNVERIFIED until the first signed AAB is built and smoke
# tested on a device (no Gradle/Android SDK in the audit VM).

# Local plugin registered by class reference in MainActivity;
# its @PluginMethod methods are invoked reflectively by the bridge.
-keep class com.ascend.training.AppSettingsPlugin { *; }
-keep class com.ascend.training.MainActivity { *; }

# Keep line numbers so Play Console / Sentry stack traces stay readable.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
