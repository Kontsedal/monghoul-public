# Scripts

This directory contains utility scripts for maintenance and development. `package.json` names
each script that a person runs.

| Folder | What lives there |
|---|---|
| `checks/` | The gates: the lints, the boot budget, the CSP check, the dependency age, the import cycles and the server coverage floors. |
| `release/` | Building and shipping the app: the sidecar build, the icons, the version bump, the release steps, the store packers, the packaged smoke test and the third-party notices. |
| `fixtures/` | The Docker test fixtures and the demo: start, stop and seed them, and the native servers that CI runs on macOS. |
| `storybook/` | The tools that drive Storybook: screenshots, the README pictures, the layout check and the visual baselines. |
| `video/` | The video harness: recording, stitching and the scene stills. |
| `dev/` | Helpers for work on the code: the sidecar build when it is missing, the rerun of failed tests, the branch inventory, the commit-drop proxy, the v1 formats module, and the tool that moves files and rewrites their paths. |
| `lib/` | The modules the scripts share, and the child processes that some of them start. |
| `harness/` | The engine harnesses that CI runs against the packaged sidecar. |
| `scripts/` itself | `v1-store-fixtures.ts` and `v2-store-fixture.ts`, which write the store fixtures under `tests/fixtures/`. The fixtures' manifests record these paths and a hash of the files, so they stay here. |

## Icon Generation

`scripts/release/generate-icons.ts` generates every app icon from the root `logo.svg` file.

## Usage

Run the icon generation script:

```bash
bun run icons
```

The script:
1. Renders `logo.svg` to PNG at each size that a platform needs
2. Writes `icon.ico` for Windows (16-256px)
3. Writes `icon.icns` for macOS (16-1024px, needs `iconutil` on macOS)
4. Writes a Linux icon set at several sizes

## Generated Files

- `src-tauri/icons/` - The set that `tauri.conf.json` bundles. These files are in git.
- `build/icon.png`, `build/icon.ico`, `build/icon.icns`, `build/icons/` - Intermediate files.
  `build/` is not in git.

## Requirements

`sharp` is a dev dependency. Run `bun install` before the script.

## Customization

Edit `logo.svg` in the project root, then run `bun run icons` to regenerate all icons.

---

## Storybook Screenshots

`scripts/storybook/storybook-shot.ts` renders any Storybook story to a PNG. The app-level stories are
whole-app scenes, so this is how a UI change gets looked at without booting the app and clicking
to the state under discussion.

```bash
bun run shot --list                                  # what is in the index
bun run shot 'Workspace/Default'                     # one story, by title/name
bun run shot 'Query Tab/*' 'Modals/Create*'          # globs
bun run shot --all --theme monghoul-light            # everything, in another palette
bun run shot 'Marketing/*' --width 1680 --scale 2    # the website's shots
```

Output goes to `out/shots/` (git-ignored). Flags: `--out`, `--theme`, `--width`, `--height`,
`--scale`, `--settle`, `--url`.

It drives a headless Chromium over the DevTools protocol (`scripts/lib/browser/cdp.ts`) and finds the
browser itself — Edge on Windows, Chrome or Chromium elsewhere. `MONGHOUL_BROWSER` points it at a
specific binary. If Storybook is not already serving it starts one and stops it again afterwards,
so a cold run works; keep `bun run storybook` up when shooting repeatedly.

`scripts/storybook/readme-shots.ts` takes the README's pictures in `assets/` with one command. Each picture
names its story, window, crop and WebP quality in the script. It starts its own Storybook on port
6107, with line 1 of `WORKING_VERSION.txt` in the status bar, so it needs no version bump.

```bash
bun run readme:shots                      # every picture, into assets/
bun run readme:shots hero redis           # some of them
bun run readme:shots --out out/readme     # somewhere else, to look at first
```

Console errors are collected per story and printed with the results — a story that painted but
logged is not a story that passed. `.wiki/guides/story-catalog.md` is the full guide.
