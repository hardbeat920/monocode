#!/usr/bin/env bash
# Package an already-built native executable; do not build or launch the app.
# Development bundles use separate data; release bundles use installed app data.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != Darwin ]; then
  echo 'macOS app bundles must be packaged on macOS.' >&2
  exit 1
fi

native_profile="${1:-release}"
native_target="${2:-${CARGO_TARGET_DIR:-crates/monocode-gpui/target}}/$native_profile"
native_version="${3:-$(sed -n 's/^version = "\([^"]*\)".*/\1/p' crates/monocode-gpui/Cargo.toml)}"
if [ "$native_profile" = release ]; then
  native_data_mode="${4:-monocode-data}"
else
  native_data_mode="${4:-dev-data}"
fi
case "$native_data_mode" in
  dev-data|monocode-data) ;;
  *) echo "Unknown data mode: $native_data_mode" >&2; exit 1 ;;
esac
native_bundle="$native_target/Monocode Native.app"
native_binary="$native_target/monocode-gpui"
if [ ! -f "$native_binary" ]; then
  echo "Missing native executable: $native_binary" >&2
  echo 'Build it with cargo first, or use npm run native:build.' >&2
  exit 1
fi

mkdir -p "$native_bundle/Contents/MacOS" "$native_bundle/Contents/Resources"
# Replace the inode atomically so macOS does not reuse an older signature cache.
cp "$native_binary" "$native_bundle/Contents/MacOS/monocode-gpui.next"
mv -f "$native_bundle/Contents/MacOS/monocode-gpui.next" "$native_bundle/Contents/MacOS/monocode-gpui"
cp src-tauri/icons/icon.icns "$native_bundle/Contents/Resources/monocode.icns"
# macOS 26 draws the Liquid Glass icon from Assets.car; the .icns covers older releases.
cp src-tauri/macos/Assets.car "$native_bundle/Contents/Resources/Assets.car"
# Ship the app's attribution and the license texts for GPUI and embedded assets.
# Add these before signing so the signature covers the notices too.
native_licenses="$native_bundle/Contents/Resources/licenses"
mkdir -p "$native_licenses"
cp LICENSE NOTICE docs/native/LICENSE-GPUI-APACHE docs/native/LICENSE-MERMAID-MIT "$native_licenses/"
cp crates/monocode-gpui/assets/hugeicons.LICENSE \
  crates/monocode-gpui/assets/dark-plus.LICENSE \
  crates/monocode-gpui/assets/native-editor.LICENSE.txt "$native_licenses/"
cp crates/monocode-gpui/assets/material/LICENSE "$native_licenses/material-icons.LICENSE"
rm -f "$native_licenses/Geist-OFL.txt"
# Bundle a CLI wrapper so Homebrew casks and local installs can symlink `monocode`
# onto PATH without breaking LaunchServices or macOS menu bar registration.
mkdir -p "$native_bundle/Contents/Resources/bin"
cat > "$native_bundle/Contents/Resources/bin/monocode" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail

source_path="$0"
while [ -L "$source_path" ]; do
  link_dir="$(cd -P "$(dirname "$source_path")" && pwd)"
  source_path="$(readlink "$source_path")"
  case "$source_path" in
    /*) ;;
    *) source_path="$link_dir/$source_path" ;;
  esac
done
script_dir="$(cd -P "$(dirname "$source_path")" && pwd)"
app_bundle="$(cd -P "$script_dir/../../.." && pwd)"
app_binary="$app_bundle/Contents/MacOS/monocode-gpui"

if [ ! -x "$app_binary" ]; then
  echo "Monocode Native executable not found at: $app_binary" >&2
  exit 1
fi

case "${1:-}" in
  version|check-update|update|app|app-mcp|visual|visual-mcp|-V|--version|-h|--help)
    exec "$app_binary" "$@"
    ;;
esac

for arg in "$@"; do
  case "$arg" in
    --check-data|--dev-data|--monocode-data|--monocode-db|--fixture|--chat-fixture|--visual-fixture|-h|--help|-V|--version)
      exec "$app_binary" "$@"
      ;;
  esac
done

if [ "$#" -eq 0 ]; then
  exec open -a "$app_bundle"
fi

if [ "$#" -eq 1 ] && [ "${1#-}" = "$1" ]; then
  target_path="$1"
  if [ -d "$target_path" ]; then
    target_path="$(cd "$target_path" && pwd)"
  fi
  exec open -a "$app_bundle" --args --cwd "$target_path"
fi

if [ "$#" -eq 2 ] && [ "$1" = "--cwd" ]; then
  target_path="$2"
  if [ -d "$target_path" ]; then
    target_path="$(cd "$target_path" && pwd)"
  fi
  exec open -a "$app_bundle" --args --cwd "$target_path"
fi

exec "$app_binary" "$@"
CLI
chmod 755 "$native_bundle/Contents/Resources/bin/monocode"
# Launch the binary itself: an exec'ing launcher changes the pid version, and macOS
# then refuses the menu bar item. The app reads MonocodeDataMode from Info.plist.
native_executable="monocode-gpui"
native_short_version="${native_version%%-*}"
native_build_version="$native_short_version"
if [[ "$native_version" == *-preview.* ]]; then
  native_build_version="${native_version##*-preview.}"
elif [[ "$native_version" == *-fork.* ]]; then
  fork_tail="${native_version##*-fork.}"
  native_build_version="${fork_tail%%.*}"
fi
native_git_commit="${MONOCODE_NATIVE_GIT_SHORT_SHA:-}"
if [ -z "$native_git_commit" ] && [ -n "${MONOCODE_NATIVE_GIT_SHA:-}" ]; then
  native_git_commit="${MONOCODE_NATIVE_GIT_SHA:0:8}"
fi
if [ -z "$native_git_commit" ] && command -v git >/dev/null 2>&1; then
  native_git_commit="$(git rev-parse --short=8 HEAD 2>/dev/null || true)"
fi
native_git_plist=""
if [ -n "$native_git_commit" ]; then
  native_git_plist="<key>MonocodeGitCommit</key><string>$native_git_commit</string>"
fi
rm -f "$native_bundle/Contents/MacOS/monocode-launcher"
cat > "$native_bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$native_executable</string>
<key>MonocodeDataMode</key><string>$native_data_mode</string>
<key>CFBundleIdentifier</key><string>dev.usemono.gpui</string>
<key>CFBundleName</key><string>Monocode Native</string>
<key>CFBundleDisplayName</key><string>Monocode Native</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$native_short_version</string>
<key>CFBundleVersion</key><string>$native_build_version</string>
<key>MonocodeNativeVersion</key><string>$native_version</string>
$native_git_plist
<key>CFBundleIconFile</key><string>monocode.icns</string>
<key>CFBundleIconName</key><string>AppIcon</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
native_identity="${MONOCODE_NATIVE_SIGNING_IDENTITY:--}"
if [ "$native_identity" = - ]; then
  codesign --force --sign - "$native_bundle"
else
  codesign --force --sign "$native_identity" --options runtime --timestamp \
    --entitlements src-tauri/Entitlements.plist "$native_bundle"
fi
printf 'App: %s\n' "$native_bundle"
