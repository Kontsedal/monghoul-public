---
title: The webview runs under a Content Security Policy, checked in Chromium and in the built app
type: decision
covers:
  - scripts/lib/browser/cspPolicy.ts @97cb37721a1f
  - scripts/lib/browser/cspJourney.ts @41701cfa2da2
  - scripts/checks/csp-check.ts @00047b484636
  - src-tauri/tauri.conf.json @0347d34e3322
  - src/renderer/platform/cspViolations.ts @ee8e522e17c2
  - src/renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck.ts @8ab381628b77
  - src/sidecar/system/releaseNotes.ts @9a753e2fc6ce
  - src/sidecar/system/remoteImages.ts @92eb2a5757c7
  - src/renderer/features/markdownViewer/markdownImage.tsx @7072e5846701
  - tests/rules/renderer/rendererNetworkGuard.unit.test.ts @955216945e1d
edges:
  - {type: related, target: sidecar-auth-token.md}
  - {type: related, target: trpc-over-http-not-tauri-ipc.md}
  - {type: tested-by, target: ../../scripts/lib/browser/__tests__/cspPolicy.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The webview runs under a Content Security Policy, checked in Chromium and in the built app

The app's interface is a web page in the system's webview, and a Content Security Policy says what
that page may load and connect to. A script that runs in the page can use the sidecar token, so the
policy limits what an injected script can load, run and reach. Read this page before you add a
remote address, a worker, an inline script or an image source to the renderer. The trap: a change
that works in a browser with no policy can be refused in the built app, and `bun run csp:check`
shows it. `scripts/lib/browser/cspPolicy.ts` holds it, and `app.security` in
`src-tauri/tauri.conf.json` holds the same three values.
`scripts/lib/browser/__tests__/cspPolicy.unit.test.ts` fails when they differ.

## The policy, directive by directive

| Directive | Sources | Why |
|---|---|---|
| `default-src` | `'none'` | Anything not named below is refused: media, manifests, frames. |
| `script-src` | `'self'` | The bundle is files of the app. No inline script and no `eval`. |
| `style-src` | `'self' 'unsafe-inline'` | The views set `style=` in many places, and Monaco and other libraries add `<style>` elements. Without it, both are refused. |
| `img-src` | `'self' data:` | The app CSS and Monaco's CSS use `data:` images, and the Database Map's export preview draws its SVG through one. No `blob:` image is drawn. A remote image in a Markdown preview reaches the window only as a `data:` address the sidecar read. |
| `font-src` | `'self' data:` | Monaco loads a `data:` font. |
| `connect-src` | `'self' ipc: http://ipc.localhost http://127.0.0.1:*` | The sidecar on its random loopback port, and Tauri's IPC: `ipc://localhost` on macOS and Linux, `http://ipc.localhost` on Windows. Tauri adds neither itself: `tauri-codegen` never edits `connect-src`. |
| `worker-src` | `'self' blob:` | The language workers are files of the app, and Monaco starts its editor worker from a `blob:` URL. |
| `frame-src`, `object-src`, `base-uri`, `form-action`, `frame-ancestors` | `'none'` | No frame, plugin, `<base>`, form post or framing. |

`devCsp`, the policy of `tauri dev`, adds only `'unsafe-inline'` to `script-src` and
`ws://localhost:5173` to `connect-src`. Vite puts React's refresh code in an inline script and
reloads over that socket.

## How to change the policy

1. First ask whether the sidecar can make the read. A feature that needs the internet asks the
   sidecar, and the policy stays as it is.
2. Change the directive in `scripts/lib/browser/cspPolicy.ts` and in `app.security` of
   `src-tauri/tauri.conf.json`: `csp`, `devCsp` and `dangerousDisableAssetCspModification`. The
   unit test above fails when the two files differ.
3. Correct the table above, with the reason.
4. Run `bun run build:renderer`, then `bun run csp:check`, which walks the built app under the policy.

## What the window reads from the internet: nothing

The window connects only to the app and the sidecar. A feature that needs the internet asks the
sidecar, which makes the read with bounds of its own.
[outside-servers](../guides/outside-servers.md) lists every server that the app calls. Two features
read for the window:

- **The release notes after an update.** `connect-src` refuses GitHub's releases API to
  the renderer, so `system.releasesSince` reads it in the sidecar
  (`src/sidecar/system/releaseNotes.ts`). It sends no credential. Its limits are 10 seconds, 4 MB and five
  pages. A zod schema keeps only the tag and the body. A source run reads `MONGHOUL_RELEASES_API` in
  its place, which `csp:check` points at a stand-in. A release build ignores it.
- **A remote image in a Markdown preview.** `img-src` refuses it. `img-src https:` was rejected,
  because a note an assistant or a file wrote could then make the window call any server, with the
  user's address, each time it draws. A sidecar proxy that loads each image by itself was rejected
  for the same reason. The preview shows a placeholder that names the host, with Load
  (`markdownImage.tsx`). `system.remoteImage` then reads that one image
  (`src/sidecar/system/remoteImages.ts`): `https` only, a public address only, no redirect, no
  credential, an `image/*` type, 5 MB and 10 seconds. It answers a `data:` address. The name is
  resolved again by the read, so a host that answers DNS with a public address and then a private
  one can pass the check. The user's click bounds that.

Everything else the renderer loads is the app's own or a `data:` or `blob:` address. That is
Monaco's workers and fonts, the `@fontsource` fonts, the logo and the CSS images. It is also the
Database Map's export preview, and the live updates and tRPC calls to the sidecar. A file the user saves in browser mode
uses a `blob:` download, which the policy does not govern. Links and the report e-mail open in the
system browser. There is no `<video>`, `<audio>`, `<iframe>`, WebSocket, `sendBeacon` or `asset:`
address in the renderer.

`tests/rules/renderer/rendererNetworkGuard.unit.test.ts` parses each shipped renderer file. It fails on a `fetch`
of an absolute `http(s)` address, and on any absolute address its allow-list does not name with a
reason.

## What Tauri does to the policy

From Tauri's source (`tauri-utils`, `tauri` and `tauri-codegen`):

- At build time Tauri puts a nonce placeholder on each `<style>` element and on each `<script>`
  whose `src` starts with `http`, and hashes each inline script.
- At run time it sends the policy as a `Content-Security-Policy` header on each HTML answer, with a
  fresh nonce and the hashes added to `script-src` and `style-src`. Other files get no header.
- A nonce in `style-src` makes a browser ignore `'unsafe-inline'`, and every inline `style=`
  would break. `dangerousDisableAssetCspModification: ["style-src"]` keeps Tauri out of that
  directive.

The page Tauri embeds has no inline script, no nonce and no `<meta>` policy. So the header Tauri sends
is the policy as written, and `csp:check` sends the same.

## Dynamic code in the bundle

Searched in `out/renderer/assets` for `new Function`, `Function("`, `eval(`, `setTimeout` with a
string, a WebAssembly compile and an import of a `blob:` or `data:` URL:

- The aggregation builder checks a stage for a syntax error with acorn (`stageBodyCheck.ts`), which
  the stage card loads on its first check, off the tab's start path. `new Function` cannot do this:
  under the policy it throws an `EvalError`, and the check flags nothing.
- echarts calls `new Function` in its map parser only when `JSON.parse` is missing, which no
  webview lacks.
- lodash calls `Function("return this")` only when neither `global` nor `self` exists. `self` is
  the window in a page and the global in a worker.
- `eval(` in the TypeScript worker is text: the `declare function eval` line of a bundled type
  library.

## How `csp:check` tests it without the app window

- Playwright answers every request to `http://tauri.localhost`, the webview's origin on Windows,
  with a file of `out/renderer`. The page answer carries the policy as a header.
- A real sidecar from source answers the page, with the same origin check and CORS as the app.
- The journey (`scripts/lib/browser/cspJourney.ts` and `scripts/checks/csp-check.ts`) runs on a SQLite demo file.
  It opens a table, the SQL editor and a run, and the chart view with its PNG export through a
  stubbed save dialog. It opens a context menu, the command palette, and an import with a stubbed
  open dialog. Then the settings drawer, the AI access set-up, Operation Logs, a custom theme saved
  and applied, a SQLite Database Map's export preview, and a detached window.
- Before boot the probe stubs the shell's app version and records an older one. So the first
  launch after an update reads its notes from a loopback stand-in for GitHub through the sidecar.
  The note holds a remote, a `data:` and a local image. The data and local ones must draw, and the
  remote one must show its placeholder. Load must then answer with the sidecar's reason and a
  browser link. The probe's image has a private address, which the sidecar refuses with no network.
- When the shared fixtures answer, it also runs the aggregation builder with a valid stage and a
  broken one, which must be flagged. It runs the Database Map with a scan, a PostgreSQL table and
  the Redis key browser. Each profile is read-only or write-protected. A fixture that does not answer skips
  its steps, so CI's `browser-journey` job runs the SQLite part.
- Every `securitypolicyviolation` event and every console line about the policy fails the run.
  Then an inline `<script>` and a `fetch` to a foreign origin must be blocked, and the inline
  script's refusal must reach the sidecar's log with no token in it.
- The probe polls the page from Node. Playwright polls a page function with `eval`, which the
  policy refuses.
- The browser runs with `LocalNetworkAccessChecks` off. A routed page has no address, so Chromium
  counts it as public and refuses its calls to the loopback sidecar. See below.

## A violation in an installed app

A release build has no devtools. `src/renderer/platform/cspViolations.ts` reports each violation,
20 at most, through the renderer's logger to `app.log`. The line is
`Content Security Policy violation`, with the directive, the line number, and the blocked and source
addresses without query or fragment.

## Local Network Access

Chromium's Local Network Access check asks before a page from a less private address calls a more
private one, such as loopback. A page served by an app has no address, and Chromium may count it
as public. The check would then stop the page from calling the sidecar. WebView2 has it turned off
(`MicrosoftEdge/WebView2Feedback#5456`), and an update can turn it on.

- The sidecar answers the earlier form of the check, the preflight with
  `Access-Control-Request-Private-Network: true`, with `Access-Control-Allow-Private-Network:
  true` to an allowed origin (`httpServer.ts`).
- The permission form of the check has no header answer. The app sets no browser argument to turn
  it off, because that weakens a protection of the app's own webview.
- What to watch: a WebView2 update after which the app shows "Server connection lost" on Windows,
  with "loopback address space" in the devtools console of a debug build.

## What is proven where

- Chromium, by `csp:check`: the journey runs with no violation under the
  policy, and the policy blocks inline script and foreign connections.
- The built app, by reading its embedded page: Tauri adds no nonce or hash, so the header is the
  policy as written.
- WebView2, WKWebView and WebKitGTK running the installed app: `csp:check` does not cover them. The
  release rehearsal checks them by hand (`RELEASING.md`), with the violation lines in `app.log`.
