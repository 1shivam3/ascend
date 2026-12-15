# Build the signed release AAB for Google Play (Windows PowerShell).
#
# Prerequisites (see docs/RELEASE.md):
#   - Node + npm, JDK 21 (JAVA_HOME set), Android SDK
#     (ANDROID_HOME set, or %LOCALAPPDATA%\Android\Sdk)
#   - android\keystore.properties + upload keystore (owner-only;
#     without them the AAB builds UNSIGNED and Play will reject it)
#
# Usage: .\scripts\build-aab.ps1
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

if (-not (Test-Path "android\keystore.properties")) {
    Write-Warning "android\keystore.properties not found - the AAB will be UNSIGNED. See docs/RELEASE.md."
}

Write-Host "==> Installing web dependencies"
npm ci
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Building bundled web app (static export)"
npm run build:native
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Syncing Capacitor (copies web assets + plugins into android\)"
npx cap sync android
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# AND-15: bump versionCode for every Play upload (see build-aab.sh).
if ($env:SKIP_VERSION_BUMP -ne "1") {
    $gradlePath = "android\app\build.gradle"
    $gradle = Get-Content $gradlePath -Raw
    if ($gradle -match 'versionCode (\d+)') {
        $next = [int]$Matches[1] + 1
        $gradle = $gradle -replace 'versionCode \d+', "versionCode $next"
        Set-Content $gradlePath $gradle -NoNewline
        Write-Host "==> Bumped versionCode: $next"
    } else {
        Write-Error "versionCode not found in $gradlePath"; exit 1
    }
}

Write-Host "==> Building release AAB"
Push-Location android
try {
    .\gradlew.bat bundleRelease
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

$aab = "android\app\build\outputs\bundle\release\app-release.aab"
Write-Host "==> Done: $aab"
Get-Item $aab | Select-Object FullName, Length
