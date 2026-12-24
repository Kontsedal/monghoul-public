# The Linux build environment, pinned to the oldest distribution the site promises to support.
#
# An AppImage does not make a binary portable. It carries libraries, and both they and the
# application link against the glibc of the machine that built them, so the BUILD HOST sets the
# floor. Built on Ubuntu 24.04, `usr/bin/monghoul` requires GLIBC_2.39 and the bundled libraries
# require up to 2.38, so the artifacts refuse to start on 22.04 (2.35) or 20.04 (2.31) while the
# download page promises 20.04.
#
# 22.04 rather than 20.04, because Tauri v2 links `webkit2gtk-4.1` and 20.04 carries only 4.0.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# `libwebkit2gtk-4.1-dev` is the package that decides this base. It reached 22.04 through
# jammy-updates rather than the release pocket, so the update lists have to be read first.
# `unzip` is here because Bun's installer refuses without it, and `xdg-utils` because the
# AppImage bundler copies xdg-mime and xdg-open into the AppDir and fails without them. `patchelf`
# is the one the AppImage build uses: see `patchelfProblem` in scripts/lib/release/releaseBuild.ts.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential curl wget file ca-certificates git \
      libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
      libayatana-appindicator3-dev librsvg2-dev \
      libfuse2 patchelf desktop-file-utils appstream \
      pkg-config python3 unzip xz-utils xdg-utils \
    && rm -rf /var/lib/apt/lists/*

# The toolchain the repo pins, installed HERE rather than left to the first cargo call.
#
# `rust-toolchain.toml` pins 1.94.1 and rustup fetches it on demand inside the crate. Leaving it
# to then makes every build depend on static.rust-lang.org answering at that moment, and a
# download that fails there surfaces as `cargo metadata` failing, which the Tauri CLI reports as a
# panicked `Option::unwrap()` in interface/rust.rs with the real cause several lines above it.
# Keep this version in step with src-tauri/rust-toolchain.toml.
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --default-toolchain none
ENV PATH="/root/.cargo/bin:${PATH}"
RUN rustup toolchain install 1.94.1 --profile minimal --component clippy --component rustfmt \
    && rustup default 1.94.1

RUN curl -fsSL https://bun.sh/install | bash
ENV PATH="/root/.bun/bin:${PATH}"

# Node is what the renderer build runs on.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# linuxdeploy runs its own AppImage and a container has no /dev/fuse unless it is given one.
# Extracting instead costs a little time and needs no privileges.
ENV APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true PATCHELF=/usr/bin/patchelf

WORKDIR /src
