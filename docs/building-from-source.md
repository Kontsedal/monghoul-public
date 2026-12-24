# Build from source

This page builds Monghoul on macOS, Windows or Linux, for development or as an app to install.
The [README](../README.md) has the short version.

Every platform needs the same four tools:

- [Bun](https://bun.sh) 1.5.0. CI pins this version in `.github/workflows/ci.yml`.
- [Rust](https://rustup.rs) through rustup. `src-tauri/rust-toolchain.toml` pins 1.94.1, and
  rustup installs it on the first build. If it does not, run
  `rustup toolchain install 1.94.1 --component clippy rustfmt`.
- The [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. The
  sections below name them.
- [Node.js](https://nodejs.org) LTS, which the Tauri CLI, Storybook and the Vitest client tests
  run on.

Docker is needed for the integration suites only.

Then, on every platform:

```bash
git clone https://github.com/Kontsedal/monghoul-public.git
cd monghoul-public
bun install --frozen-lockfile
bun run dev             # starts the app; the first run also compiles the sidecar
```

In `bun run dev` the renderer reloads on save. The sidecar runs from source, so a change under
`src/sidecar/` takes effect when you restart the app. A development build keeps its secrets key in a
file beside its data, so it never asks for the system keychain.

`bun run build:app` builds an installable app for your own machine. It compiles the sidecar, then
runs `tauri build` with `src-tauri/tauri.local.conf.json`, which turns off the updater files (they
need the release key) and signs a macOS app ad-hoc.

What a build of your own has, and has not:

- **No telemetry.** The official builds get a Mixpanel token at build time, and a build without one
  sends nothing. No `.env` file is needed.
- **The updater stays on.** When a newer official release is out, the app offers it, and the update
  replaces your build with the official one. It installs only a file signed by the release key in
  `src-tauri/tauri.conf.json`.
- **The same data.** The app keeps its connections in the same folder as an official install, so
  the two share them.

## macOS

1. Install the Xcode Command Line Tools: `xcode-select --install`.
2. Install Rust: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`, then open a new
   terminal.
3. Install Bun 1.5.0: `curl -fsSL https://bun.sh/install | bash -s "bun-v1.5.0"`.
4. Install Node.js LTS, from [nodejs.org](https://nodejs.org) or with a version manager.
5. Clone and install as above. `bun run dev` runs the app.
6. Build the app for your Mac's chip:

   ```bash
   bun run build:app -- --bundles app,dmg
   open src-tauri/target/release/bundle/macos/Monghoul.app
   ```

   The app is in `src-tauri/target/release/bundle/macos/`, and the disk image is in
   `src-tauri/target/release/bundle/dmg/`. Copy `Monghoul.app` to `/Applications` to keep it.

To build for the other chip, add its Rust target and build the sidecar for it. For an Intel app on
an Apple silicon Mac:

```bash
rustup target add x86_64-apple-darwin
bun run build:server -- mac-x64
bun x tauri build --target x86_64-apple-darwin --bundles app,dmg --config src-tauri/tauri.local.conf.json
```

That app is in `src-tauri/target/x86_64-apple-darwin/release/bundle/macos/`. For an Apple silicon
app on an Intel Mac, use `aarch64-apple-darwin` and `mac-arm64`.

You built the app on this Mac, so macOS does not quarantine it and it opens with no Gatekeeper
prompt. Its signature is ad-hoc, so macOS knows it only as this exact build:

- At its first start, the app asks for the keychain item that holds its secrets key. Choose
  "Always Allow" and enter your login password. A new build can ask again.
- If the official app is installed, the item belongs to it, so your build asks for it the same way.

## Windows

1. Install the Microsoft C++ Build Tools with the "Desktop development with C++" workload.
   Windows 10 and 11 have WebView2.
2. Install Rust with `rustup-init.exe` from [rustup.rs](https://rustup.rs), Bun 1.5.0 as
   [bun.sh](https://bun.sh/docs/installation) shows, and Node.js LTS from
   [nodejs.org](https://nodejs.org).
3. Clone and install as above, then build:

   ```powershell
   bun run build:app
   ```

   The installers are in `src-tauri\target\release\bundle\nsis\` and `...\bundle\msi\`. They are
   not code-signed, so SmartScreen asks you to confirm the first run.

## Linux

1. Install the packages. On Debian or Ubuntu:

   ```bash
   sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev \
     libssl-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev
   ```

   `libdbus-1-dev` is for the keyring crate. Other distributions are on the Tauri prerequisites page.
2. Install Rust, Bun 1.5.0 and Node.js LTS as on macOS (steps 2 to 4).
3. Clone and install as above, then build a package:

   ```bash
   bun run build:app -- --bundles deb      # or: --bundles rpm
   ```

   The package is in `src-tauri/target/release/bundle/deb/` (or `rpm/`). The release AppImage
   needs extra build settings: `scripts/release/release-build.ts` sets them.
