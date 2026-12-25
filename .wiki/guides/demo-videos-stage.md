---
title: Demo videos: what a take runs and what it needs
type: guide
covers:
  - scripts/video/record-video.ts @98bb2d863222
  - scripts/lib/video/stage.ts @365cea245c0b
  - scripts/lib/appSidecar.ts @8ed6748e65bb
  - scripts/lib/browser/tauriStubAliases.ts @3a1a44173ed3
  - vite.video.config.ts @df5cc16e9c7c
  - scripts/fixtures/seed-demo.ts @1d3953b0d076
edges:
  - {type: part-of, target: demo-videos.md}
  - {type: related, target: demo-queries.md}
  - {type: related, target: ../flows/renderer-sidecar-handshake.md}
last_verified: 2026-12-25
confidence: high
---

# Demo videos: what a take runs and what it needs

Read this page before a first take: what a take starts, the tools to install and the state the demo data
must be in. The map of the video pages is [demo-videos](demo-videos.md).

## What a take actually runs

In this order, per scene:

1. **MongoDB** — the demo instance on 27099 (`docker/docker-compose.demo.yml`) or
   the replica set on 27022 (`mongodb-replica` in `docker/docker-compose.test.yml`). Only started if
   nothing already answers on the port. A PostgreSQL, ClickHouse or Redis server is only checked: start
   it with `bun run demo:up`. A scene that uses more than one server names the others in
   `alsoServers`, and the stage checks them before `arrange` changes anything.

   Run `bun run demo:check` before a take that shows the connection tree. A seed drops the
   databases it owns and removes nothing else. So anything a session copied into 27099 stays
   there, and it gets photographed. The check names the extra databases, checks the seeds of the other demo servers too, and exits
   1 on a problem. `demo:up` prints the same report at the end. `bun run demo:clean` drops the extra
   databases, and leaves the seeded ones alone. `bun run demo:down && bun run demo:up` is the wider
   remedy that also re-seeds. `first-connection` cannot defend itself: it creates its connection on
   camera, so no `arrange` step can pass it a database list.

   `demo:clean` is a separate command, and it refuses to run on a server it does not
   own. A seed runs often and without thought, so dropping is typed rather than inherited: it is
   not part of `demo:up`. Before it deletes anything it asks `docker ps` for the `monghoul-demo`
   container, because a port is not proof. A person can run their own mongod on 27099, and then a
   "stray" database is their work.
2. **The sidecar** — `scripts/lib/appSidecar.ts`, the same boot the client-integration suite uses,
   in a fresh temp `MONGHOUL_DATA_DIR`. A recording can never see or damage your own workspace.
3. **Vite** — `vite.video.config.ts` on 5273, a new server for each scene.
4. **Chromium** — Playwright's, recording from the moment the context opens.
5. **The page** — `http://localhost:5273/?port=…&token=…`, which is how
   `bridge.ts` finds the sidecar outside Tauri. See
   [../flows/renderer-sidecar-handshake.md](../flows/renderer-sidecar-handshake.md).

`vite.video.config.ts` is the real Vite config plus the Tauri stub aliases from
`scripts/lib/browser/tauriStubAliases.ts`. `.storybook/main.ts` shares them, because Storybook needs
each of those entries and the second browser host needs the same ones.

## Requirements

- **The version, first.** The footer prints `__APP_VERSION__`, which `vite.config.ts` defines from
  `package.json`, and that file carries the last SHIPPED version until `bun run bump` runs. A take
  made mid-cycle stamps the previous release in the status bar and in the poster frame.
  `bun run video` warns when the two numbers disagree, before the first
  take.
- **A tree that is not being edited.** A take runs the real renderer against a real Vite dev server,
  so saving any file under `src/renderer/` mid-run fires HMR and the scene dies. It often dies with
  a `boundingBox` timeout that looks like a broken scene and is not. Start a run and leave the repo
  alone.
- Docker, for whichever MongoDB the scene names. **The demo instance is a single-node replica set**
  (`docker/mongodb-demo/`), which is why `showcase-explore` can point the cluster
  monitor at the same cluster it queries. A monitor against a standalone
  has no replication state and renders its panels correctly empty. It listens on the PUBLISHED port
  rather than the usual `27099:27017` mapping. A replica set advertises the address it
  listens on, and that address has to mean the same thing inside and outside the container. Rebuilding it needs a re-seed:
  `docker compose -f docker/docker-compose.demo.yml up -d --wait --build && bun run demo:seed`.
- `ffmpeg` and `ffprobe` on PATH. `--no-encode` skips them and leaves the recording in `raw/`.
- Playwright's Chromium: `bunx playwright install chromium`. Bun does not run postinstall for
  untrusted dependencies, so this is a manual step after a fresh `bun install`.

## The demo data and the script runtime

- **The demo instance can hold other databases.** Most scenes pass `DEMO_DATABASES` as the connection's
  allow-list, so the tree on camera holds only seeded databases. It leaves out `shop`. The showcase
  segments pass a list of their own that has it.
- **Scenes write to real collections.** The hero edits an order total; `schema-index` creates an
  index. That is the point — they are demonstrations of writes — but the demo data is not
  pristine afterwards. `bun run demo:seed` resets
  MongoDB, Redis and SQLite, and `bun run demo:up` resets PostgreSQL and ClickHouse.
- **A scene's `cleanup` runs however the take ends**: after a good take, a failed one, `--probe` and
  Ctrl+C. It does not run when the process is killed, or when `arrange` throws. So an `arrange` that
  changes a demo server undoes its own half-done work.
- **A scene that creates its connection on camera cannot tidy the tree.** `first-connection` has no
  `arrange` step that could pass an allow-list, so the tree shows what is on the instance. Run
  `bun run demo:check` first.
- **Import and export cannot be recorded.** Both need a native file dialog of the Tauri host. The
  stubs (`.storybook/mocks/tauri-core.ts`, `.storybook/mocks/tauri-dialog.ts`) answer with a fixed path
  and a made-up grant, which the real sidecar refuses.
- **`scripts/` is typechecked against the node lib, so there is no `document`.** A
  `page.waitForFunction(() => document.querySelectorAll(...))` fails to compile. Count through a
  Playwright locator instead.
