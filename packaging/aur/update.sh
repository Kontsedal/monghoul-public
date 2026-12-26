#!/usr/bin/env bash
# Writes the AUR package of a published release: a PKGBUILD and the .SRCINFO the AUR needs.
#
#   packaging/aur/update.sh 3.0.1 <folder>
#
# It takes the deb's SHA-256 from the release's SHA256SUMS. Then it builds the package in an Arch
# container, which downloads the deb and checks it against that hash. It pushes nothing and needs no
# secret: the `aur` job of release.yml pushes the two files. It needs curl and Docker.
set -euo pipefail

VERSION="${1:?Pass the version, such as 3.0.1}"
OUT="${2:?Pass the folder to write to}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# archlinux:base-devel, pinned.
IMAGE="archlinux@sha256:754e5935939a70ad97ee24578ecab61bd0d04575d9d6ad0a4063bda57c825d36"
RELEASE="https://github.com/Kontsedal/monghoul-public/releases/download/v${VERSION}"

# An Arch pkgver has no hyphen, and a release candidate does not go to the AUR.
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "❌ ${VERSION} is not a final version such as 3.0.1." >&2
  exit 1
fi

deb="Monghoul_${VERSION}_amd64.deb"
sums="$(curl -fsSL --retry 3 "${RELEASE}/SHA256SUMS")"
sha="$(awk -v name="$deb" '$2 == name || $2 == "*" name { print $1 }' <<<"$sums")"
if ! [[ "$sha" =~ ^[0-9a-f]{64}$ ]]; then
  echo "❌ SHA256SUMS of v${VERSION} has no hash for ${deb}." >&2
  exit 1
fi

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
sed -e "s/^pkgver=.*/pkgver=${VERSION}/" \
  -e "s/^pkgrel=.*/pkgrel=1/" \
  -e "s/^sha256sums=.*/sha256sums=('${sha}')/" \
  "$HERE/PKGBUILD" >"$OUT/PKGBUILD"

# makepkg refuses root. `-d` skips the dependencies, which a repackage does not need to build.
docker run --rm --user "$(id -u):$(id -g)" --env HOME=/tmp --volume "$OUT:/out" "$IMAGE" \
  bash -euc '
    mkdir /tmp/build && cd /tmp/build && cp /out/PKGBUILD .
    makepkg -d --noconfirm
    bsdtar -tf monghoul-bin-*.pkg.tar.zst | grep -qx usr/bin/monghoul
    makepkg --printsrcinfo >/out/.SRCINFO
  '
echo "✅ ${OUT}/PKGBUILD and .SRCINFO are for ${VERSION}."
