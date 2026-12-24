---
title: Symptoms, from what you see to the page that explains it
type: guide
covers: []
edges:
  - {type: related, target: how-to.md}
  - {type: related, target: ../glossary.md}
last_verified: 2026-12-22
confidence: high
---

# Symptoms

Find the message or the behaviour you see, and open the page beside it. Messages in quotes are the
words of the app or of the database, and `…` stands for a name or a number.

The trap: several engines share one message. Take the page of the engine you use when a row names more
than one.

## In the app

| What you see | Page and section |
|---|---|
| "Monghoul could not start", or a `STORE_…` code such as `STORE_UNKNOWN_STAGE` | [storage](../modules/storage.md#how-the-store-starts), [sidecar-startup](../flows/sidecar-startup.md#what-can-go-wrong) |
| "Sidecar process exited before SERVER_READY was received" in the log | [sidecar-startup](../flows/sidecar-startup.md#what-can-go-wrong), [tauri-shell](../modules/tauri-shell.md#when-it-fails) |
| "Server connection lost" | [tauri-shell](../modules/tauri-shell.md#when-it-fails) |
| `Content Security Policy violation` in `app.log` | [webview-content-security-policy](../decisions/webview-content-security-policy.md#a-violation-in-an-installed-app) |
| "Unknown outcome", "Outcome unknown" or "Write outcome unknown" | [query-run-coordinator](../modules/query-run-coordinator.md#when-a-run-ends-as-unknown-outcome) |
| "Commit outcome unknown" or "Transaction ended" | [postgresql-sessions](../modules/postgresql-sessions.md#commit-and-rollback) |
| "Replaced by a newer run", or a Run refused because a write still runs | [query-run-coordinator](../modules/query-run-coordinator.md#the-tab-and-its-writes) |
| "Waiting for a slot" | [query-run-coordinator](../modules/query-run-coordinator.md#stops-the-deadline-and-the-wait-for-a-slot), [postgresql-leases](../modules/postgresql-leases.md#permits) |
| "database is locked", or "Another program holds a lock on the file" | [sqlite-host](../modules/sqlite-host.md#when-another-program-locks-the-file) |
| "This file is not a SQLite database." | [sqlite-host](../modules/sqlite-host.md#what-open-does) |
| "Trust this SSH server?", or an SSH host key that is not trusted or has changed | [providers-generations](../modules/providers-generations.md#the-ssh-host-key-check) |
| A `mongodb+srv` name is not found (`querySrv ENOTFOUND`), or works outside the app only | [bun-dns-srv-lookups](../pitfalls/bun-dns-srv-lookups.md#what-the-fix-costs) |
| A MongoDB connection fails for another reason | [connection-lifecycle](../flows/connection-lifecycle.md#test) |
| A query stops with a timeout | [query-run-coordinator](../modules/query-run-coordinator.md#the-default-time-limits) |
| "Connection timed out while connecting to the server." on PostgreSQL | [postgresql-connections](../modules/postgresql-connections.md#test-connection), [pg-connect-hangs-under-bun](../pitfalls/pg-connect-hangs-under-bun.md) |
| "Password needed" on a connection | [providers-generations](../modules/providers-generations.md#session-passwords) |
| The browser opens for a sign-in, or an OIDC sign-in fails | [one-oidc-sign-in-per-profile](../decisions/one-oidc-sign-in-per-profile.md) |
| The app cannot use the system keychain, or saved passwords cannot be read | [password-storage](../modules/password-storage.md#the-four-key-states) |
| "Auto-run stopped before a command that can change data" | [write-protection](../modules/write-protection.md#an-auto-run-on-open) |
| A confirm before a query, or a write that the connection refuses | [write-protection](../modules/write-protection.md#what-counts-as-destructive) |
| "This result cannot be edited." | [postgresql-edits-server](../modules/postgresql-edits-server.md#which-read-may-be-edited), [clickhouse-edits](../modules/clickhouse-edits.md#which-reads-can-be-edited), [sqlite-writes](../modules/sqlite-writes.md#grid-edits-which-read-can-be-edited) |
| A staged edit turns stale, or a row changed since the read | [postgresql-edits-draft](../modules/postgresql-edits-draft.md#when-the-draft-turns-stale), [mongodb-staged-edits](../modules/mongodb-staged-edits.md) |
| A write review expired | [postgresql-writes-review](../modules/postgresql-writes-review.md#the-token) |
| `db.… is not a function` in a MongoDB script | [how-to-engine](how-to-engine.md#a-shell-helper-on-db) |
| The editor completes a member that fails at run time | [a-declaration-and-its-runtime-drift-both-ways](../pitfalls/a-declaration-and-its-runtime-drift-both-ways.md) |
| A number lost its type, or an export of loaded rows says "Export failed" | [exact-result-types](../flows/exact-result-types.md#what-reads-them) |
| A half-written export file stays on the disk | [dataTransfer](../modules/dataTransfer.md#what-a-stopped-or-failed-export-leaves) |
| An imported file loses its first column name | [byte-order-marks-at-read-boundaries](../pitfalls/byte-order-marks-at-read-boundaries.md) |
| Generated documents fail to insert | [generated-data-must-satisfy-the-collection](../pitfalls/generated-data-must-satisfy-the-collection.md) |
| "Redis Cluster is not supported" or "Redis Sentinel is not supported" | [redis-connections](../modules/redis-connections.md#which-servers-it-refuses) |
| A Redis command is refused | [redis-command-table](../modules/redis-command-table.md#the-command-table) |
| A Redis value has no edit, or another client changed the key | [redis-inspector-edits](../modules/redis-inspector-edits.md#what-the-inspector-may-edit) |
| "AI access could not start" | [mcp-transport](../modules/mcp-transport.md#the-listener) |
| An assistant's request waits, expires or is denied | [mcp-approval](../flows/mcp-approval.md#bounds-and-failure-modes) |
| An assistant cannot call a tool that is on | [mcp-lazy-tools-not-callable-in-claude-code](../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md) |
| A database, schema or table is missing in the tree | [connection-tree-select](../modules/connection-tree-select.md#the-rules-it-keeps) |
| A tab's text conflicts with a change in another window | [tab-save-lanes](../flows/tab-save-lanes.md#the-conflict-choice) |
| You need the app's log, or its data folder | [run-and-debug](run-and-debug.md#where-the-logs-are) |
| Another window shows old data | [detached-windows](../flows/detached-windows.md#how-a-window-learns-of-a-write-in-another-window) |

## In development

| What you see | Page and section |
|---|---|
| `bun run layout:check` is red | [no-width-may-break-the-content](../decisions/no-width-may-break-the-content.md#what-it-checks) |
| `bun run visual:check` is red | [visual-baselines](visual-baselines.md#when-a-run-is-red) |
| `lint:tokens` is red | [how-to-renderer](how-to-renderer.md#when-linttokens-fails) |
| `lint:filesize` or `lint:functionsize` is red | [no-source-file-over-800-lines](../decisions/no-source-file-over-800-lines.md) |
| `lint:deps-age` or `audit:prod` is red | [dependency-overrides](../decisions/dependency-overrides.md#triage-by-reachability-and-measure-it) |
| CI fails where your machine passes | [ci-differs-from-the-local-check-run](../pitfalls/ci-differs-from-the-local-check-run.md) |
| A test fails once and then passes, or a suite is red or slow | [flaky-not-broken](../pitfalls/flaky-not-broken.md), [testing-running](testing-running.md) |
| A test is green and checks nothing, or is skipped | [tests-that-cannot-fail](../pitfalls/tests-that-cannot-fail.md), [how-to](how-to.md#run-the-tests-of-one-engine) |
| `expect(…).rejects` hangs | [bun-rejects-matcher](../pitfalls/bun-rejects-matcher.md) |
| `console.log` prints nothing in Vitest | [vitest-reporter-hides-console](../pitfalls/vitest-reporter-hides-console.md) |
| Each `npx` exits 1 | [npm-and-npx-cannot-run-from-this-root](../pitfalls/npm-and-npx-cannot-run-from-this-root.md) |
| `LOG_LEVEL=debug` adds no lines | [run-and-debug](run-and-debug.md#get-more-detail) |
| The development store is broken, or was made by another branch | [run-and-debug](run-and-debug.md#reset-the-development-store) |
| ``resource path `binaries/server-…` doesn't exist`` | [run-and-debug](run-and-debug.md#install-and-run) |
| `tauri dev` runs old sidecar code | [tauri-dev-does-not-restart-the-sidecar](../pitfalls/tauri-dev-does-not-restart-the-sidecar.md) |
| Every story fails at once | [a-stale-capture-profile-blames-storybook](../pitfalls/a-stale-capture-profile-blames-storybook.md) |
| A rename of the store fails with `EBUSY` | [bun-sqlite-prepare-keeps-the-store-open](../pitfalls/bun-sqlite-prepare-keeps-the-store-open.md) |
| A new field disappears between the window and the sidecar | [zod-strips-unknown-fields](../pitfalls/zod-strips-unknown-fields.md) |
| A clear of a field writes nothing | [drizzle-set-omits-undefined](../pitfalls/drizzle-set-omits-undefined.md) |
| A Tailwind utility does nothing | [unlayered-css-beats-every-tailwind-utility](../pitfalls/unlayered-css-beats-every-tailwind-utility.md) |
| `cn()` drops `text-10` | [tailwind-merge-eats-the-text-size](../pitfalls/tailwind-merge-eats-the-text-size.md) |
| The editor flashes a light theme, or a diff is blank in the packaged app | [monaco-paints-before-its-theme-and-its-tokenizer-exist](../pitfalls/monaco-paints-before-its-theme-and-its-tokenizer-exist.md), [monaco-editor-worker-not-bundled](../pitfalls/monaco-editor-worker-not-bundled.md) |

No row fits? Add a line to [misses.md](../misses.md), or a row here when you find the page.
