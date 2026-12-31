#!/usr/bin/env bash
# Build AIswitch+ Linux bundles (AppImage / deb / rpm) from the current worktree.
#
# Purpose:
#   Local / CI helper for Linux x64 Tauri bundles. It only builds and validates
#   the toolchain; it never commits, pushes, signs, or publishes releases.
#
# Requirements:
#   - Linux host with Node.js, pnpm, Rust toolchain (rust-toolchain.toml) and
#     Tauri Linux system libraries (GTK3, WebKit2GTK 4.1/4.0, libsoup, AppIndicator).
#   - `pnpm install --frozen-lockfile` already run in the repository root.
#   - Bundle tools: patchelf (AppImage), dpkg-deb (deb), rpmbuild (rpm).
#   Ubuntu/Debian packages (Ubuntu 22.04+):
#     build-essential clang lld pkg-config libssl-dev libgtk-3-dev librsvg2-dev \
#     libayatana-appindicator3-dev libwebkit2gtk-4.1-dev libsoup-3.0-dev \
#     patchelf dpkg-dev rpm file xdg-utils
#
# Usage:
#   bash scripts/build-linux.sh
#   LINUX_BUNDLES=appimage,deb bash scripts/build-linux.sh
#   LINUX_BUNDLES=deb bash scripts/build-linux.sh
#
# Environment:
#   LINUX_BUNDLES                 Comma-separated subset of appimage,deb,rpm
#                                 (default: appimage,deb,rpm).
#   CARGO_TARGET_DIR              Optional Cargo target/cache directory; leave
#                                 unset or point to a large/scratch disk as needed.
#   CARGO_HOME, TMPDIR, XDG_CACHE_HOME, npm/pnpm stores
#                                 Honored as-is (inherited by pnpm/cargo/Tauri);
#                                 this script does not hardcode any external paths.
#   LINUXDEPLOY_EXCLUDED_LIBRARIES
#                                 Defaults to the same host-library exclusion list
#                                 used by the release workflow for AppImage builds.
#   LINUX_SKIP_SYSCHECK=1         Skip pkg-config system dependency checks.
#
# After a successful build, artifacts are under:
#   ${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/{appimage,deb,rpm}/
# Generate a fork latest.json manifest with:
#   node scripts/generate-linux-manifest.mjs \
#     --assets-dir <assets-dir> --tag v<version> \
#     --base-url https://github.com/<owner>/<repo>/releases/download \
#     --output latest.json

set -euo pipefail

usage() {
  sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi
if [[ $# -gt 0 ]]; then
  echo "错误：不支持的参数：$*（使用 --help 查看用法）" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "错误：scripts/build-linux.sh 仅支持在 Linux 主机上运行（当前：$(uname -s)）。" >&2
  exit 1
fi

for tool in node pnpm cargo rustc pkg-config; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "错误：未找到 $tool。请先安装 Node.js、pnpm 与 Rust 工具链，并确认其在 PATH 中。" >&2
    exit 1
  fi
done

if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
  echo "错误：缺少 node_modules。请先在仓库根目录运行：pnpm install --frozen-lockfile" >&2
  exit 1
fi

# Normalize/validate bundle list.
RAW_BUNDLES="${LINUX_BUNDLES:-appimage,deb,rpm}"
BUNDLES=""
declare -A SEEN_BUNDLES=()
IFS=',' read -r -a _bundle_parts <<< "$RAW_BUNDLES"
for raw in "${_bundle_parts[@]}"; do
  item="$(printf '%s' "$raw" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  case "$item" in
    appimage|deb|rpm) ;;
    "")
      continue
      ;;
    *)
      echo "错误：LINUX_BUNDLES 含不支持的 bundle 类型：$raw（仅支持 appimage,deb,rpm）" >&2
      exit 2
      ;;
  esac
  if [[ -z "${SEEN_BUNDLES[$item]:-}" ]]; then
    SEEN_BUNDLES[$item]=1
    BUNDLES="${BUNDLES:+$BUNDLES,}$item"
  fi
done
if [[ -z "$BUNDLES" ]]; then
  echo "错误：LINUX_BUNDLES 为空（示例：LINUX_BUNDLES=appimage,deb,rpm）" >&2
  exit 2
fi

if [[ "${LINUX_SKIP_SYSCHECK:-0}" != "1" ]]; then
  missing_pkgs=()
  for pkg in gtk+-3.0 librsvg-2.0 ayatana-appindicator3-0.1; do
    if ! pkg-config --exists "$pkg" 2>/dev/null; then
      missing_pkgs+=("$pkg")
    fi
  done
  if ! pkg-config --exists webkit2gtk-4.1 2>/dev/null && ! pkg-config --exists webkit2gtk-4.0 2>/dev/null; then
    missing_pkgs+=("webkit2gtk-4.1 或 webkit2gtk-4.0")
  fi
  if ! pkg-config --exists libsoup-3.0 2>/dev/null && ! pkg-config --exists libsoup-2.4 2>/dev/null; then
    missing_pkgs+=("libsoup-3.0 或 libsoup-2.4")
  fi
  if [[ ${#missing_pkgs[@]} -gt 0 ]]; then
    echo "错误：缺少 Linux 构建系统依赖（pkg-config 未找到：${missing_pkgs[*]}）。" >&2
    echo "Ubuntu/Debian 可安装：" >&2
    echo "  sudo apt-get install -y build-essential clang lld pkg-config libssl-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libwebkit2gtk-4.1-dev libsoup-3.0-dev patchelf dpkg-dev rpm file xdg-utils" >&2
    echo "（如确需跳过检查可设置 LINUX_SKIP_SYSCHECK=1）" >&2
    exit 1
  fi
fi

has_bundle() {
  local needle="$1"
  [[ ",$BUNDLES," == *",$needle,"* ]]
}

if has_bundle appimage && ! command -v patchelf >/dev/null 2>&1; then
  echo "错误：构建 AppImage 需要 patchelf（Ubuntu/Debian: sudo apt-get install -y patchelf）。" >&2
  exit 1
fi
if has_bundle deb && ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "错误：构建 deb 需要 dpkg-deb（Ubuntu/Debian: sudo apt-get install -y dpkg-dev）。" >&2
  exit 1
fi
if has_bundle rpm && ! command -v rpmbuild >/dev/null 2>&1; then
  echo "错误：构建 rpm 需要 rpmbuild（Ubuntu/Debian: sudo apt-get install -y rpm）。" >&2
  exit 1
fi

export LINUXDEPLOY_EXCLUDED_LIBRARIES="${LINUXDEPLOY_EXCLUDED_LIBRARIES:-libwayland-*.so*;libXcursor.so*;libxkbcommon.so*}"

cd "$REPO_ROOT"

echo "[build-linux] repo:    $REPO_ROOT"
echo "[build-linux] bundles: $BUNDLES"
if [[ -n "${CARGO_TARGET_DIR:-}" ]]; then
  echo "[build-linux] CARGO_TARGET_DIR=$CARGO_TARGET_DIR"
fi
if [[ -n "${CARGO_HOME:-}" ]]; then
  echo "[build-linux] CARGO_HOME=$CARGO_HOME"
fi
echo "[build-linux] LINUXDEPLOY_EXCLUDED_LIBRARIES=$LINUXDEPLOY_EXCLUDED_LIBRARIES"
echo "[build-linux] running: pnpm tauri build --bundles $BUNDLES"

pnpm tauri build --bundles "$BUNDLES"

TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/src-tauri/target}"
echo "[build-linux] 构建完成。产物目录：$TARGET_DIR/release/bundle/{appimage,deb,rpm}/"
echo "[build-linux] 下一步可生成 latest.json：node scripts/generate-linux-manifest.mjs --assets-dir <assets-dir> --tag v<version> --base-url <base-url> --output latest.json"
