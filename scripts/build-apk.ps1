# Build a debug APK for on-device testing (Windows PowerShell).
# For the Play Store release bundle use scripts\build-aab.ps1.
#
# Prerequisites: Node + npm, JDK 21 (JAVA_HOME set), Android SDK
# (ANDROID_HOME set, or %LOCALAPPDATA%\Android\Sdk).
# No machine-specific paths are hardcoded here — set JAVA_HOME /
# ANDROID_HOME in your environment instead.
#
# Usage: .\scripts\build-apk.ps1
$ErrorActionPreference = "Stop"

Set-Location (Join-Path $PSScriptRoot "..")

if (-not $env:ANDROID_HOME) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
    if (Test-Path $defaultSdk) {
        $env:ANDROID_HOME = $defaultSdk
    } else {
        Write-Error "ANDROID_HOME is not set and no default SDK location found."
    }
}

Write-Host "==> Building bundled web app (static export)"
npm run build:native
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Syncing Capacitor"
npx cap sync android
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Building debug APK"
Push-Location android
try {
    .\gradlew.bat assembleDebug
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

$apk = "android\app\build\outputs\apk\debug\app-debug.apk"
Write-Host "==> Done: $apk"
Get-Item $apk | Select-Object FullName, Length
