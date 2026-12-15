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

# AND-15: every Play upload needs a fresh versionCode. Bump it in
# build.gradle (and leave the change in the working tree to commit
# with the release) so a forgotten manual bump can never make Play
# reject the upload. Skipped only with SKIP_VERSION_BUMP=1 (rebuild
# of the exact same release artifact).
if [ "${SKIP_VERSION_BUMP:-}" != "1" ]; then
  python3 - <<'PYEOF'
import pathlib, re
p = pathlib.Path('android/app/build.gradle')
s = p.read_text()
s2, n = re.subn(r'versionCode (\d+)', lambda m: f"versionCode {int(m.group(1)) + 1}", s, count=1)
assert n == 1, 'versionCode not found in android/app/build.gradle'
p.write_text(s2)
print('==> Bumped versionCode:', re.search(r'versionCode (\d+)', s2).group(1))
PYEOF
fi

echo "==> Building release AAB"
(cd android && ./gradlew bundleRelease)

AAB="android/app/build/outputs/bundle/release/app-release.aab"
echo "==> Done: $AAB"
ls -lh "$AAB"
