# Packaging

This folder holds what the app needs to reach users outside the GitHub release: the Microsoft
Store package, the Docker build for Linux, and the definitions for the package managers.
[`RELEASING.md`](../RELEASING.md) is the release itself. This page says what each file is for,
which command uses it, and when.

| Path | What it is | Used by | When |
|---|---|---|---|
| `msstore/AppxManifest.xml` | The Microsoft Store package manifest, with `{{…}}` values to fill | `scripts/release/msstore-pack.ts` | `bun run release:store`, after a release |
| `msstore/identity.json` | The package identity from Partner Center | `scripts/release/msstore-pack.ts` | the same |
| `linux-build/Dockerfile` | The Linux build machine, Ubuntu 22.04 | `linux-build/build.sh` | a release by hand |
| `linux-build/build.sh` | Builds the deb, rpm and AppImage in that machine | `bun run release:linux:docker` | a release by hand |
| `winget/winget-locale.en-US.yaml` | The winget description of the package | a person, by hand | a first submission, or a change of the description |
| `homebrew/monghoul.rb` | A Homebrew cask | a person, by hand | not submitted |
| `aur/PKGBUILD` | The `monghoul-bin` package for the Arch User Repository | a person, by hand | not submitted |
| `flathub/` | The Flathub manifest and the three files it installs | a person, by hand | not submitted |
| `appimagehub/Monghoul` | The AppImageHub entry: the repository's address | a person, by hand | not submitted |

The Mac App Store build has no file here. Its parts are listed under "Mac App Store" below.

## Signing

| Build | Signed by | Where |
|---|---|---|
| macOS `.dmg` and app | A Developer ID certificate, then notarised by Apple with the ticket stapled | the `build` job of `.github/workflows/release.yml`, with `MAC_SIGNING: developer-id` |
| Mac App Store package | The Mac App Store certificates | `scripts/release/mas-pack.ts`, on a Mac |
| Windows installer | No code signature | the `build` job |
| Microsoft Store package | Microsoft, after the upload | Partner Center |
| Linux deb, rpm and AppImage | No package signature | the `build` job, or `linux-build/` |
| The updater file of each platform | The updater key, as a `.sig` beside the file | the `sign-updates` job |

Every installed app checks the updater signature before it installs an update.
[`RELEASING.md`](../RELEASING.md) has "The updater key", "Windows code signing" and "When the
Apple membership ends".

## Microsoft Store

```bash
bun run release:store
```

Run it on Windows with the Windows SDK installed. It builds the Windows target with
`scripts/release/release-build.ts`, and then `scripts/release/msstore-pack.ts` packs it:

1. It copies what the NSIS installer puts in its install folder: the app, the sidecar and the
   bundled resources.
2. It makes the Store images, and fills `AppxManifest.xml` with the version and with the identity
   from `identity.json`.
3. It runs `makepri` and `makeappx`, and writes the `.msix` to
   `src-tauri/target/release/bundle/msix/`.

Upload the `.msix` in Partner Center. The script signs nothing, because Microsoft signs the package.
`--spike` packs with a placeholder identity, for a test install in developer mode. The Store refuses
that package.

The values in `identity.json` come from Partner Center, under Product management and Product
identity. They are not secret, because every installed package shows them in its manifest.

A Store install keeps its data in the package's own folder (`src-tauri/src/msix.rs`). It starts with
no connections, and an uninstall deletes its data. The Store delivers its updates, so the app's own
updater stays off.

## Mac App Store

```bash
bun run scripts/release/mas-icu.ts --arch universal     # once for each Bun version
bun run release:mas -- --build-number <n> --profile <path>
```

The parts of this build:

| File | What it does |
|---|---|
| `scripts/release/mas-icu.ts` | Builds the ICU library and a Bun runtime that does not call Apple's ICU, which App Review refuses. The output goes to `~/.cache/monghoul-mas-icu/`. |
| `scripts/release/mas-pack.ts` | Builds the sidecar with that runtime, runs `tauri build` with the `mas` feature, signs the sidecar and the app, and packs a signed `.pkg`. `release:mas` runs it. |
| `src-tauri/tauri.appstore.conf.json` | The Tauri settings of the store build. |
| `src-tauri/entitlements/mas.app.plist` | The app's sandbox entitlements. |
| `src-tauri/entitlements/mas.sidecar.plist` | The sidecar's entitlements: the sandbox, inherited from the app. |
| `src-tauri/src/mas.rs` | The `mas` cargo feature. It leaves the updater out, and tells the sidecar that the store delivers updates. |

**The provisioning profile is not in the repository**, and `.gitignore` refuses any
`*.provisionprofile`. Download it from the Apple developer portal and keep it outside the
repository, with the signing certificates. Pass its path with `--profile <path>`, or set
`MAS_PROVISIONING_PROFILE`. The two signing identities come from `MAS_APP_IDENTITY` and
`MAS_INSTALLER_IDENTITY`. `release:mas` stops before the build when it has no profile.

`--local --arch arm64` builds a sandboxed app signed with the Developer ID, which runs on this Mac.
It needs no profile and makes no package. Upload a store package with Apple's Transporter app.

The store build prints a few date formats differently, for example Japanese, Chinese and Arabic
dates. It uses ICU's own patterns in place of Apple's.

## Linux, built in Docker

```bash
bun run release:linux:docker
```

`linux-build/build.sh` builds the deb, rpm and AppImage in the machine that `linux-build/Dockerfile`
describes. It mounts the repository read-only, clones it inside the container at the same commit,
and writes the files and the AppImage's `.sig` to `linux-build/out/`. It empties that folder first,
so an older version's files cannot reach a new release. It needs `.env.prod`, because the updater
signature needs the key. A release holds a `.sig` for the updater files only, so the script leaves
the deb's and the rpm's `.sig` in the container.

The machine is Ubuntu 22.04, the same as the Linux leg of `release.yml`. The build host sets the
oldest glibc the packages accept, and Tauri v2 needs `webkit2gtk-4.1`, which 20.04 does not have.
The Dockerfile installs Rust 1.94.1. Keep it in step with `src-tauri/rust-toolchain.toml`.

Use it for a release by hand, as `RELEASING.md` says. A release on GitHub Actions builds Linux on
its own runner.

### Traps in the Linux bundles

- **The AppStream file has two names.** `src-tauri/tauri.conf.json` installs
  `src-tauri/com.monghoul.app.metainfo.xml` as `/usr/share/metainfo/com.monghoul.app.metainfo.xml`
  in the deb and the rpm, and as `com.monghoul.app.appdata.xml` in the AppImage. AppImageHub reads
  the description from a file that ends in `appdata.xml`. `appimagetool` fails the build when the
  file name does not start with the component id `com.monghoul.app`.
- **`bundle/appimage_deb/` is never cleaned.** Tauri builds the AppImage from an intermediate deb
  in `src-tauri/target/release/bundle/appimage_deb/`, and neither it nor `bundle/appimage/` is
  emptied between runs. A file renamed in the settings stays there under its old name. Delete both
  folders before you trust a rename. The error is `failed to run linuxdeploy`, and `--verbose`
  shows the cause.
- **`AppRun` must be 0755.** Tauri caches `AppRun-x86_64` in `~/.cache/tauri` as 0770, and a
  sandbox such as firejail then refuses to start the AppImage. `scripts/release/release-build.ts` and
  `build.sh` set it to 0755 and build again.
- **The icon is named `monghoul`.** The bundlers install the icon as `monghoul.png`, so
  `src-tauri/com.monghoul.app.desktop` says `Icon=monghoul`. `linuxdeploy` fails on an icon name
  that is not in the bundle.

## The package managers

None of these files changes by itself. Each copy here is the one we edit, and a submission copies
it to the channel's own repository.

| Channel | Its repository | Status |
|---|---|---|
| winget | `microsoft/winget-pkgs`, `manifests/m/Monghoul` | Published. The `distribute` job submits each final release. |
| Homebrew | `Homebrew/homebrew-cask`, `Casks/m/monghoul.rb` | Not submitted. |
| AUR | `aur.archlinux.org/monghoul-bin.git` | Not submitted. |
| Flathub | `flathub/com.monghoul.app` | Not submitted. |
| AppImageHub | `AppImage/appimage.github.io`, `data/Monghoul` | Not submitted. |

### winget

The `distribute` job of `release.yml` runs `wingetcreate update` for each final release. It changes
the version and the installer address, and keeps the description that winget already has.
`bun run release:winget` does the same by hand, with `komac` or `wingetcreate`.

`winget/winget-locale.en-US.yaml` is the description, in winget's format. Use it for a first
submission with `komac new` or `wingetcreate new`, or to change the description in winget by hand.
Editing the file changes nothing in winget by itself.

### Homebrew

`homebrew/monghoul.rb` is a cask for the two `.dmg` files. Homebrew's
[Acceptable Casks](https://docs.brew.sh/Acceptable-Casks) refuses an app that needs Gatekeeper
bypassed. The macOS builds are signed and notarised, so they pass that rule. The page also asks
for a notable project, by Homebrew's shared notability rules. Read it before you submit. A tap of
our own, such as `Kontsedal/homebrew-tap`, needs no review and can use the cask as it is.

To submit, on a Mac:

```bash
brew tap --force homebrew/cask
cp packaging/homebrew/monghoul.rb "$(brew --repository homebrew/cask)/Casks/m/monghoul.rb"
cd "$(brew --repository homebrew/cask)"
brew audit --new --cask monghoul     # must pass before a pull request
brew install --cask monghoul
brew uninstall --cask monghoul
```

Then open a pull request against `Homebrew/homebrew-cask`.

### AUR

`aur/PKGBUILD` repackages the official `.deb`, so the package is `monghoul-bin`. It keeps
`!strip`, because stripping breaks the Bun sidecar. The AUR is a git remote that accepts a push
from an account with an SSH key. `makepkg` runs on Arch only; elsewhere use
`docker run --rm -v "$PWD:/pkg" -w /pkg archlinux:base-devel`.

```bash
git clone ssh://aur@aur.archlinux.org/monghoul-bin.git
cd monghoul-bin
cp <repo>/packaging/aur/PKGBUILD .
makepkg --printsrcinfo > .SRCINFO   # the AUR refuses a push without it
makepkg -si                          # build and install it to check
git add PKGBUILD .SRCINFO && git commit -m "monghoul-bin <version>" && git push
```

`.SRCINFO` is generated from `PKGBUILD`, so it is not kept here.

### Flathub

`flathub/com.monghoul.app.yml` uses `extra-data`: Flathub ships no binary, and each user's machine
downloads the official `.deb` and checks it against the recorded SHA-256. The runtime is GNOME 49,
which still has `libwebkit2gtk-4.1`. The other three files are the desktop entry, the AppStream
file and the icon that the manifest installs.

`flathub/com.monghoul.app.metainfo.xml` is a copy of `src-tauri/com.monghoul.app.metainfo.xml`.
Edit both, and keep one line different: the `<launchable type="desktop-id">` is
`Monghoul.desktop` in `src-tauri/`, because Tauri names the entry from the product name, and
`com.monghoul.app.desktop` here, because the manifest installs it under that name. A wrong
launchable passes `appstreamcli validate` and fails `appstreamcli compose`. The two desktop
entries differ in `Icon` only. `tests/rules/repo/appstreamCopies.unit.test.ts` fails when either pair
differs anywhere else.

`bun run release:prepare` adds each final release to `<releases>` in both AppStream files, through
`scripts/lib/release/metainfoRelease.ts`. A release candidate gets no entry. Do not add an entry by hand.

The screenshots in the AppStream file are the README's pictures in `assets/`, served from the
`main` branch of `Kontsedal/monghoul-public`. A software centre and Flathub fetch them by that
address, so keep the file names. Check both files with `appstreamcli validate --pedantic`.

Under Flatpak the app does not check for updates, and the application menu says that they come
from Flatpak (`src/sidecar/platform/installKind.ts`). To build and run it:

```bash
flatpak install -y --user flathub org.gnome.Platform//49 org.gnome.Sdk//49
flatpak-builder --user --force-clean --install build packaging/flathub/com.monghoul.app.yml
flatpak run --user com.monghoul.app
```

Submit it with a pull request against `flathub/flathub`, on the `new-pr` branch.

### AppImageHub

`appimagehub/Monghoul` is the whole entry: a file in `data/`, named for the app, that holds the
repository's address. AppImageHub's CI finds the AppImage on the releases page. To submit, add the
file to a fork of `AppImage/appimage.github.io` and open a pull request. Check the AppImage first:

```bash
./Monghoul_*.AppImage --appimage-extract
ls squashfs-root/usr/share/metainfo/                       # the AppStream file must be here
appstreamcli validate squashfs-root/usr/share/metainfo/*.xml
desktop-file-validate squashfs-root/*.desktop
```

## On every release

Three files name a version and a checksum: the cask names 1.12.2, and the `PKGBUILD` and the
Flathub manifest name 1.12.1. That is the last version that someone checked each one against. No
script changes them, because the checksums exist only after `publish` has released the files.
Step 5 of `RELEASING.md` brings the one you submit up to the release.

| File | Needs |
|---|---|
| `homebrew/monghoul.rb` | `version`, and the `sha256` of both the arm and the Intel `.dmg` |
| `aur/PKGBUILD` | `pkgver`, the `sha256sums` of the amd64 `.deb`, and `pkgrel` back to 1 |
| `flathub/com.monghoul.app.yml` | the `url`, `sha256` and `size` of the amd64 `.deb` |

```bash
gh release download v<VERSION> --repo Kontsedal/monghoul-public \
  --pattern '*.dmg' --pattern '*_amd64.deb' --dir /tmp/rel
sha256sum /tmp/rel/*
stat -c '%s %n' /tmp/rel/*_amd64.deb   # Flathub also needs the exact size
```

Once a cask or the Flathub app is published, each channel watches the GitHub releases API
(`livecheck` and `x-checker-data`) and opens its own update pull request. The AUR does not: each
version is a push by hand.
