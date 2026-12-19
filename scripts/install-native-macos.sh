#!/usr/bin/env bash
# Build, bundle, and atomically install Monocode Native.app on macOS.
set -euo pipefail

export PATH="$PATH:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin"

if [ "$(uname -s)" != Darwin ]; then
  echo 'Monocode Native macOS installer must be run on macOS.' >&2
  exit 1
fi

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

do_pull=0
do_relaunch=0
skip_build=0
install_cli=1
cli_dir=""
dest="/Applications/Monocode Native.app"
remote="${MONOCODE_NATIVE_GIT_REMOTE:-origin}"
branch="${MONOCODE_NATIVE_GIT_BRANCH:-main}"
profile="release"
jobs="${CARGO_BUILD_JOBS:-$(sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

usage() {
  cat <<'EOF'
Usage: scripts/install-native-macos.sh [options]

Options:
  --pull                 Fetch and build the target remote branch from a clean temporary worktree
  --no-pull              Build the current HEAD without pulling (default)
  --relaunch             Quit any running Monocode Native and reopen after install
  --no-relaunch          Leave relaunching to the caller (default)
  --dest <path>          Destination .app bundle (default: /Applications/Monocode Native.app)
  --cli-dir <path>       Directory for the `monocode` CLI symlink (default: /opt/homebrew/bin, /usr/local/bin, or ~/.local/bin)
  --no-cli               Skip installing the `monocode` CLI symlink
  --remote <name>        Git remote for --pull (default: origin)
  --branch <name>        Git branch for --pull (default: main)
  --profile <name>       Cargo profile: release or native-dev (default: release)
  --jobs <n>             Cargo parallel jobs (default: CPU count)
  --skip-build           Skip cargo build and bundle an existing binary
  -h, --help             Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pull) do_pull=1; shift ;;
    --no-pull) do_pull=0; shift ;;
    --relaunch) do_relaunch=1; shift ;;
    --no-relaunch) do_relaunch=0; shift ;;
    --dest) dest="$2"; shift 2 ;;
    --cli-dir) cli_dir="$2"; install_cli=1; shift 2 ;;
    --no-cli) install_cli=0; shift ;;
    --remote) remote="$2"; shift 2 ;;
    --branch) branch="$2"; shift 2 ;;
    --profile) profile="$2"; shift 2 ;;
    --jobs) jobs="$2"; shift 2 ;;
    --skip-build) skip_build=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$profile" in
  release) cargo_profile_args=(--release); data_mode="monocode-data" ;;
  native-dev) cargo_profile_args=(--profile native-dev); data_mode="dev-data" ;;
  *) echo "Unsupported profile: $profile" >&2; exit 2 ;;
esac

stage=""
worktree_parent=""
worktree_dir=""
cleanup() {
  if [ -n "$stage" ] && [ -d "$stage" ]; then
    rm -rf "$stage"
  fi
  if [ -n "$worktree_dir" ]; then
    git -C "$repo_root" worktree remove --force "$worktree_dir" >/dev/null 2>&1 || rm -rf "$worktree_dir"
    git -C "$repo_root" worktree prune >/dev/null 2>&1 || true
  fi
  if [ -n "$worktree_parent" ] && [ -d "$worktree_parent" ]; then
    rm -rf "$worktree_parent"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

build_root="$repo_root"

if [ "$do_pull" -eq 1 ]; then
  echo "MONOCODE_INSTALL_STAGE=pulling"
  GIT_TERMINAL_PROMPT=0 git -C "$repo_root" fetch --quiet "$remote" "$branch"
  if git -C "$repo_root" rev-parse --verify --quiet "refs/remotes/$remote/$branch^{commit}" >/dev/null; then
    target_ref="refs/remotes/$remote/$branch"
  elif git -C "$repo_root" rev-parse --verify --quiet "FETCH_HEAD^{commit}" >/dev/null; then
    target_ref="FETCH_HEAD"
  else
    echo "Could not resolve commit for '$remote/$branch' after fetching." >&2
    exit 1
  fi
  worktree_parent="$(mktemp -d "${TMPDIR:-/tmp}/monocode-install-worktree.XXXXXX")"
  worktree_dir="$worktree_parent/src"
  git -C "$repo_root" worktree add --quiet --detach "$worktree_dir" "$target_ref"
  build_root="$worktree_dir"
fi

git_sha="$(git -C "$build_root" rev-parse HEAD 2>/dev/null || true)"
git_short_sha="$(git -C "$build_root" rev-parse --short=8 HEAD 2>/dev/null || true)"
version="$(sed -n 's/^version = "\([^"]*\)".*/\1/p' "$build_root/crates/monocode-gpui/Cargo.toml" | head -n 1)"
if [ -z "$version" ]; then
  version="$(sed -n '/^\[workspace\.package\]/,/^\[/s/^version = "\([^"]*\)".*/\1/p' "$build_root/crates/monocode-gpui/Cargo.toml" | head -n 1)"
fi
if [ -z "$version" ]; then
  echo "Could not determine monocode-gpui version from $build_root/crates/monocode-gpui/Cargo.toml" >&2
  exit 1
fi

if [ -z "${MONOCODE_NATIVE_VERSION:-}" ]; then
  derived_version="$version"
  if [[ "$version" != *-* ]]; then
    if fork_desc="$(git -C "$build_root" describe --tags --long --match "fork-v${version}-*" HEAD 2>/dev/null)"; then
      fork_tail="${fork_desc#fork-v${version}-}"
      if [[ "$fork_tail" =~ ^([0-9]+)-([0-9]+)-g[0-9a-fA-F]+$ ]]; then
        fork_num="${BASH_REMATCH[1]}"
        fork_dist="${BASH_REMATCH[2]}"
        if [ "$fork_dist" = "0" ]; then
          derived_version="${version}-fork.${fork_num}"
        else
          derived_version="${version}-fork.${fork_num}.dev"
        fi
      fi
    fi
  fi
  export MONOCODE_NATIVE_VERSION="$derived_version"
fi
export CARGO_BUILD_JOBS="$jobs"
export MONOCODE_NATIVE_GIT_SHA="$git_sha"
export MONOCODE_NATIVE_GIT_SHORT_SHA="$git_short_sha"
export MONOCODE_NATIVE_REPO_ROOT="$repo_root"
export MONOCODE_NATIVE_GIT_REMOTE="$remote"
export MONOCODE_NATIVE_GIT_BRANCH="$branch"

target_dir="${CARGO_TARGET_DIR:-$repo_root/crates/monocode-gpui/target}"
case "$target_dir" in
  /*) ;;
  *) target_dir="$repo_root/$target_dir" ;;
esac

if [ "$skip_build" -eq 0 ]; then
  echo "MONOCODE_INSTALL_STAGE=building"
  (
    cd "$build_root"
    CARGO_TARGET_DIR="$target_dir" cargo build \
      --manifest-path crates/monocode-gpui/Cargo.toml \
      --locked \
      -p monocode-gpui \
      "${cargo_profile_args[@]}"
  )
fi

echo "MONOCODE_INSTALL_STAGE=bundling"
bash "$build_root/scripts/bundle-native-macos.sh" "$profile" "$target_dir" "$MONOCODE_NATIVE_VERSION" "$data_mode"

source_bundle="$target_dir/$profile/Monocode Native.app"
if [ ! -d "$source_bundle" ]; then
  echo "Expected bundle was not produced: $source_bundle" >&2
  exit 1
fi

echo "MONOCODE_INSTALL_STAGE=installing"
dest_parent="$(dirname "$dest")"
mkdir -p "$dest_parent"
stage="$(mktemp -d "$dest_parent/.monocode-install.XXXXXX")"
backup="$stage/previous.app"
staged_app="$stage/Monocode Native.app"

ditto "$source_bundle" "$staged_app"

if [ -e "$dest" ]; then
  mv "$dest" "$backup"
  if ! mv "$staged_app" "$dest"; then
    mv "$backup" "$dest" || true
    echo "Failed to replace $dest; restored previous installation." >&2
    exit 1
  fi
else
  mv "$staged_app" "$dest"
fi

# Refresh macOS bundle timestamp & LaunchServices icon cache so updated icons appear immediately.
touch "$dest"
lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$lsregister" ]; then
  "$lsregister" -f "$dest" >/dev/null 2>&1 || true
fi

if [ "$install_cli" -eq 1 ] && [ -x "$dest/Contents/Resources/bin/monocode" ]; then
  if [ -z "$cli_dir" ]; then
    if [ -d /opt/homebrew/bin ] && [ -w /opt/homebrew/bin ]; then
      cli_dir="/opt/homebrew/bin"
    elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
      cli_dir="/usr/local/bin"
    else
      cli_dir="$HOME/.local/bin"
    fi
  fi
  if mkdir -p "$cli_dir" 2>/dev/null; then
    cli_link="$cli_dir/monocode"
    cli_target="$dest/Contents/Resources/bin/monocode"
    can_link=0
    if [ ! -e "$cli_link" ] && [ ! -L "$cli_link" ]; then
      can_link=1
    elif [ -L "$cli_link" ]; then
      existing_target="$(readlink "$cli_link" || true)"
      case "$existing_target" in
        *"Monocode Native.app/Contents/Resources/bin/monocode") can_link=1 ;;
      esac
    fi
    if [ "$can_link" -eq 1 ]; then
      ln -sfn "$cli_target" "$cli_link"
      printf 'CLI: %s -> %s\n' "$cli_link" "$cli_target"
    else
      printf 'Skipping CLI symlink: %s already exists and does not point to Monocode Native.app\n' "$cli_link" >&2
    fi
  else
    printf 'Skipping CLI symlink: %s is not writable\n' "$cli_dir" >&2
  fi
fi

echo "MONOCODE_INSTALL_STAGE=done"
printf 'Installed: %s (v%s %s)\n' "$dest" "$MONOCODE_NATIVE_VERSION" "${git_short_sha:-unknown}"

if [ "$do_relaunch" -eq 1 ]; then
  if pgrep -f "$dest/Contents/MacOS/monocode-gpui" >/dev/null 2>&1; then
    osascript -e 'tell application id "dev.usemono.gpui" to quit' >/dev/null 2>&1 || true
    for _ in $(seq 1 25); do
      if ! pgrep -f "$dest/Contents/MacOS/monocode-gpui" >/dev/null 2>&1; then
        break
      fi
      sleep 0.2
    done
  fi
  open "$dest"
fi
