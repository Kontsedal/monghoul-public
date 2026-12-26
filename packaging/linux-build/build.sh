#!/usr/bin/env bash
#
# Build the Linux artifacts against the oldest glibc the site promises.
#
#   bash packaging/linux-build/build.sh
#
# Artifacts land in packaging/linux-build/out/. The repo is mounted read-only and the build runs
# on a clone inside the container, so nothing here touches the working tree. Cargo's registry and
# the target directory are named volumes, so a second run is incremental.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$REPO/packaging/linux-build/out"
IMAGE=monghoul-linux-build:22.04

# Git Bash rewrites anything that looks like a path in a command line, so `-v "$REPO:/host:ro"`
# reaches Docker with BOTH halves converted and the container gets no /host at all. Turn that
# rewriting off, and hand Docker a Windows path for the host side, which is what it wants there.
MOUNT_REPO="$REPO"
MOUNT_OUT="$OUT"
MOUNT_CTX="$REPO/packaging/linux-build"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
    MOUNT_REPO="$(cygpath -w "$REPO")"
    MOUNT_OUT="$(cygpath -w "$OUT")"
    MOUNT_CTX="$(cygpath -w "$REPO/packaging/linux-build")"
    ;;
esac

[ -f "$REPO/.env.prod" ] || { echo "no .env.prod; the updater signature needs it" >&2; exit 1; }

docker build -t "$IMAGE" "$MOUNT_CTX"
mkdir -p "$OUT"

# Empty the output directory first.
#
# This directory is a release set: the by-hand release path copies it into the release folder.
# A previous version's artifacts left here would go onto the new release.
rm -f "$OUT"/*

docker run --rm \
  -v "$MOUNT_REPO:/host:ro" \
  -v "$MOUNT_OUT:/out" \
  -v monghoul-cargo-registry:/root/.cargo/registry \
  "$IMAGE" bash -euo pipefail -c '
    git config --global --add safe.directory /host
    git clone -q /host /src && cd /src
    git checkout -q "$(git -C /host rev-parse HEAD)"
    cp /host/.env.prod .env.prod
    echo "HEAD: $(git log --oneline -1)"

    # Read .env.prod the way scripts/lib/envFile.ts does. It cannot be sourced: one value holds
    # an Apple team id in parentheses, which is a bash syntax error.
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line#"${line%%[![:space:]]*}"}"
      [ -z "$line" ] && continue
      case "$line" in \#*) continue ;; esac
      case "$line" in *=*) ;; *) continue ;; esac
      key="${line%%=*}"; val="${line#*=}"
      key="${key%"${key##*[![:space:]]}"}"
      val="${val#"${val%%[![:space:]]*}"}"; val="${val%"${val##*[![:space:]]}"}"
      [ -n "$key" ] && [ -n "$val" ] && export "$key=$val"
    done < .env.prod

    bun install --frozen-lockfile
    bun run build:renderer
    bun run scripts/release/build-server.ts --release

    # Tauri writes what it downloads into ~/.cache/tauri as 0770 and copies AppRun-x86_64 into the
    # AppDir with that mode, which a sandbox then refuses to execute. It has to be fixed after the
    # first build downloads it, so the build runs, chmods, and runs again.
    bun x tauri build --bundles deb,rpm,appimage || true
    chmod 0755 /root/.cache/tauri/AppRun-x86_64 2>/dev/null || true
    rm -rf src-tauri/target/release/bundle/appimage src-tauri/target/release/bundle/appimage_deb
    bun x tauri build --bundles deb,rpm,appimage

    mkdir -p /out
    find src-tauri/target/release/bundle -maxdepth 2 -type f \
      \( -name "*.deb" -o -name "*.rpm" -o -name "*.AppImage" -o -name "*.AppImage.sig" -o -name "*.deb.sig" \) \
      -exec cp {} /out/ \;
    echo "== artifacts =="
    ls -l /out
  '
