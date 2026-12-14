#!/usr/bin/env bash
# Build the signed release AAB for Google Play (macOS/Linux).
#
# Prerequisites (see docs/RELEASE.md):
#   - Node + npm, JDK 21, Android SDK (ANDROID_HOME set, or
#     ~/Library/Android/sdk on macOS / ~/Android/Sdk on Linux)
#   - android/keystore.properties + upload keystore (owner-only;
#     without them the AAB builds UNSIGNED and Play will reject it)
#
# Usage: ./scripts/build-aab.sh
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -z "${ANDROID_HOME:-}" ]; then
  if [ -d "$HOME/Library/Android/sdk" ]; then
    export ANDROID_HOME="$HOME/Library/Android/sdk"
  elif [ -d "$HOME/Android/Sdk" ]; then
    export ANDROID_HOME="$HOME/Android/Sdk"
  else
    echo "ERROR: ANDROID_HOME is not set and no default SDK location found." >&2
    exit 1
  fi
fi

if [ ! -f android/keystore.properties ]; then
  echo "WARNING: android/keystore.properties not found — the AAB will be UNSIGNED." >&2
  echo "         See docs/RELEASE.md to create the upload keystore." >&2
fi

echo "==> Installing web dependencies"
npm ci

echo "==> Building bundled web app (static export)"
npm run build:native

echo "==> Syncing Capacitor (copies web assets + plugins into android/)"
npx cap sync android

echo "==> Building release AAB"
(cd android && ./gradlew bundleRelease)

AAB="android/app/build/outputs/bundle/release/app-release.aab"
echo "==> Done: $AAB"
ls -lh "$AAB"
