# Security model

This page says what Monghoul protects, from whom, and what it does not. Each statement names the
file that makes it true. It describes the code as it is today and promises nothing about a later
version. To report a problem, follow [`SECURITY.md`](../SECURITY.md).

## The pieces and what they defend against

Every piece runs as the user who started the app, with that user's rights.

| Piece | Code | What it holds |
|---|---|---|
| The shell, Rust and Tauri v2 | `src-tauri/` | The window, the file dialogs, the updater, the key to the stored secrets. |
| The sidecar, Bun | `src/sidecar/` | The database drivers, the SQLite store, the MongoDB scripts, the MCP server. |
| The renderer, React | `src/renderer/` | The UI in the system webview, and the sidecar's token. |

The app defends against another program or web page that does not hold its tokens, a copy of
the store file, an AI assistant that asks for more than the user allows, and a changed update
file. It does not defend against a process of the same user that reads its memory or files,
hostile code that the user runs as a query, or what the database server itself allows.

## The local server and the renderer

- The sidecar listens on `127.0.0.1`, on a port the OS gives (`src/sidecar/platform/httpServer.ts`).
  At each start it makes a token with `nanoid(32)` (`src/sidecar/app.ts`) and prints it in its
  `SERVER_READY` line on stdout. The shell reads the line (`parse_server_ready` in
  `src-tauri/src/sidecar.rs`) and gives the token to the renderer through `get_server_token`.
  The shell accepts the line only with a whole-number port from 1 to 65535, a token and a host
  secret. It ignores any other `SERVER_READY` line and logs the field that failed, never the line.
- Every `/trpc` request carries the token in `Authorization: Bearer` (`bearerToken`), and the
  compare runs in constant time (`timingSafeEqualStr`). A token in `?token=` gets 401, so no
  credential of the renderer rides in a URL. The event stream sends the header too: the SSE link
  reads it with the `eventsource` package over `fetch` (`src/renderer/platform/trpcLinks.ts`).
- **The host and the origin are checked.** A request whose `Host` is not `127.0.0.1`,
  `localhost` or `[::1]` with the server's port gets 403, which stops DNS rebinding
  (`isLoopbackHost`). A request from a page on a web host gets 403 on every platform
  (`originVerdict`). On Windows any origin other than the webview's gets 403, and the Vite origins
  pass only in a source run. On macOS and Linux the webview's `Origin` is not measured, so an
  origin it could send passes and is logged once: `null`, a scheme other than `http` and `https`,
  or a page on `127.0.0.1`, `localhost` or a `.localhost` host. A request with no `Origin` passes
  the check: the tests, the smoke test and the scripts send none. The token still gates each of
  these. A caller with the port and the token, and no browser, can call every procedure.
- **CORS is exact.** A preflight from an allowed origin gets 204 with that origin and the methods
  and headers the renderer sends: `GET` and `POST`, and `Authorization`, `Content-Type` and
  `Last-Event-ID`. Any other answer to an allowed origin names only the origin, so the renderer
  can read a 401. A refused origin and a caller with no `Origin` get no `Access-Control-Allow-*`
  header. Every answer carries `Vary: Origin` (`buildCorsHeaders`). A preflight from an allowed
  origin that asks about the private network gets `Access-Control-Allow-Private-Network: true`.
- **What a page in the user's browser can do.** It cannot read the token: no shell command or
  URL gives it out. Without the token, each `/trpc` call gets 401 before any procedure runs, so
  a simple request that CORS lets through changes nothing. A page can still learn that the port
  is open, from whether a request fails, and it can send requests that cost the sidecar a 401
  each. On macOS and Linux a page on this machine, or one that sends `Origin: null` from a
  sandboxed frame, can also read the 401: the token is then the only gate, until the origin there
  is measured.
- The `/host/` routes take a second secret, which the sidecar gives the shell and no shell command
  returns, so the renderer never holds it (`src/sidecar/platform/hostRoutes.ts`). With it the shell
  turns a path the user picked in a file dialog into a grant. The import and export routes take a
  grant and never a path, so a tRPC caller cannot name a file the user did not pick ([dialog-grant](../.wiki/flows/dialog-grant.md)).
- **The webview runs under a Content Security Policy** (`app.security.csp` in
  `src-tauri/tauri.conf.json`, the same as `scripts/lib/browser/cspPolicy.ts`). Scripts and workers come
  only from the app's files, with no inline script and no `eval`. Connections go only to the app,
  Tauri's IPC and the loopback sidecar, and nothing may frame the app. Inline styles are allowed,
  because the views use them. A script that still runs in the renderer holds the token and can do
  anything the app can. The Markdown preview renders no raw HTML (`markdownViewer.view.tsx`).
  Images come only from the app or a `data:` address. Every read from the internet goes through
  the sidecar instead: the release notes after an update (`src/sidecar/system/releaseNotes.ts`), and
  a Markdown preview's remote image when the user presses Load (`src/sidecar/system/remoteImages.ts`).
  The image read takes `https` only, refuses a loopback, private or link-local address, follows no
  redirect, sends no credential, and caps the size and the time. A host that answers DNS with a
  public address and then a private one can still pass the check, because the read resolves the
  name again; the user's click on Load bounds that. A unit test fails when a renderer file holds
  an absolute `http(s)` address it does not name (`tests/rules/renderer/rendererNetworkGuard.unit.test.ts`).
- What is proven where: `bun run csp:check` runs the built renderer under the policy in Chromium,
  through the app's main screens and every engine, with no violation, and an injected inline
  script and a foreign `fetch` are blocked. It also opens the release notes after an update from a
  stand-in for GitHub, shows a local, a `data:` and a remote image in their preview, loads the
  remote one, and previews a Database Map's export image. Reading the built app shows that Tauri adds no nonce
  or hash to the policy. The installed 3.0.0-rc.2 logged no violation in WebView2 on
  Windows. The logs of WKWebView and WebKitGTK are not read yet. The first 20 violations of each
  window are written to
  `app.log` (`src/renderer/platform/cspViolations.ts`,
  [webview-content-security-policy](../.wiki/decisions/webview-content-security-policy.md)).

## Secrets at rest

The decision and its measurements are in
[secrets-key-in-os-keychain](../.wiki/decisions/secrets-key-in-os-keychain.md).

- **The root key** is 32 random bytes in the macOS Keychain, Windows Credential Manager or the
  Secret Service (`src-tauri/src/secret_key.rs`). The shell waits 30 seconds for it at most and
  passes it in `MONGHOUL_SECRET_KEY`, which the sidecar deletes when `secretKeyEnv.ts` loads. A
  release build reads only the credential store.
- **The envelope** is AES-256-GCM with a new IV each time. Its additional data names the field and
  the row, so a ciphertext cannot move to another field (`src/sidecar/platform/secrets/fieldEncryption.ts`).
- **What is encrypted**: each saved credential of a connection, the OIDC refresh token and the MCP
  token. A password in a connection string is taken out before the string is stored
  (`src/sidecar/providers/mongodb/auth/uriCredentials.ts`).

`src/sidecar/platform/secrets/secrets.ts` decides one state per launch:

| State | When | What happens |
|---|---|---|
| `keychain` | The key is here and wrote the rows. | Normal. |
| `legacy` | No key, and none ever wrote here. | The key comes from `ui_state.device_id`, a row in the same database. A copy of the database is enough to read the secrets. |
| `degraded` | Rows were written under a key this launch has not got. | Those rows cannot be read, and no new secret is written. A row still in the old format stays readable, as in `legacy`. |
| `mismatch` | A key is here, and another one wrote the rows. | New secrets use the new key. Old ones stay as they are. |

**With no credential store, a password is kept for the session by default.** On a `legacy` store
that has never stored a secret, the first save of a database password asks: "Keep for this
session", the main button, or "Store with reduced protection". Until the user chooses, and after
"Keep for this session", the sidecar keeps a typed password in memory and writes none, as Save
password off does, so the connection asks for it after a restart
(`src/sidecar/providers/profile/secretsFallback.ts`). The choice is one `kv` row, written only when
the user makes it, and the settings drawer changes it under Security. A switch to the session asks
before it deletes the stored passwords and names how many. The SSH password, the other connection
secrets, a stored sign-in and the MCP token are stored with reduced protection in either mode.

A store in `legacy` that already holds a secret keeps storing passwords with no question. Every
saved password stays readable across an upgrade, and the next launch still saves new ones
(`src/sidecar/platform/storage/__tests__/legacySecretsUpgrade.unit.test.ts`).

The settings drawer names the state. It also shows `unswept`: the key is here, but an upgrade step
that failed left values under the device key or passwords in connection strings
(`src/renderer/features/appMenuDrawer/appMenuDrawer.types.ts`). On macOS and Linux the data
folder is `0700` and the store file `0600` (`sidecar.rs`, `src/sidecar/platform/filePermissions.ts`).

**A copy of the store file** in the `keychain` state reveals no saved credential. It reveals the
rest in plain text: hosts, ports and user names, the code of tabs and saved queries, the results
kept with tabs, the operation log with query text and stored responses, and the MCP activity
trail. A credential typed into a query is stored as typed
([`PRIVACY_POLICY.md`](../legal/PRIVACY_POLICY.md), section 4).

## Write protection

Write protection is a setting on each connection
([write-protection](../.wiki/modules/write-protection.md)). For code that stays inside the
script context, it guarantees this:

- **MongoDB is guarded at the driver.** The text scan only raises the dialog.
  The proxy in `src/sidecar/providers/mongodb/script/dbProxy/` asks `writeGuard.ts` at every collection call, `db` call
  and raw command, so a method name computed at run time is caught too.
- **A read command that asks for a write is refused.** `validate` with `repair` or `fixMultikey`
  is one, also through `db.admin().validateCollection()`. A helper of `db.admin()` that the guard
  does not know is refused too (`adminHelperCommand` in `dbProxyCalls.ts`).
- **The guard judges the bytes that are sent.** The proxy makes each command and pipeline into
  its sent form once, with a BSON round trip (`sentForm.ts`). The guard judges that copy and the
  driver sends it, so a getter or a `Proxy` cannot show the guard a read and send a write
  (`src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardSecondRead.unit.test.ts`).
- **No driver object gives out the unguarded one.** `db`, a collection, a cursor, a change stream
  and the `db.admin()` handle refuse `client` and `s`. A cursor or change stream the proxy does not
  wrap also refuses `parent` and `db`, and a collection that a method resolves to is wrapped too
  (`src/sidecar/providers/mongodb/script/dbProxy/dbProxyBoundary.ts`, `src/sidecar/providers/mongodb/script/dbProxy/__tests__/dbProxyEscapes.unit.test.ts`).
- **A confirm covers the code it showed**: the bypass needs a digest of the connection, its
  revision, the database and the exact code (`src/shared/writeConfirmation.ts`).
- **Sidebar actions**, such as a drop or a rename, call `assertNotWriteProtected` in the sidecar.
- **PostgreSQL, ClickHouse, SQLite and Redis**: a write to a protected profile waits for a review.

It does not limit reads, and it is not authorization: the database's own roles are. On a
connection with any protection, a command that changes the server, such as `shutdown`,
`setParameter` or a user command, is refused wherever it runs. A run that the user confirmed in
the write protection dialog is sent with the guard off, server commands included. A script that
reaches the worker's realm, as below, reaches no driver, so it sends nothing past the guard. It can
still open its own connection to a database whose address and credentials it knows.

## The MongoDB script context

A MongoDB query is JavaScript. `runMongoKernel` runs it in a worker thread of its own, inside a
`vm` context in that worker (`src/sidecar/providers/mongodb/script/mongoKernel.ts`, `scriptHost.ts`,
`scriptWorkerMain.ts`). The query export runs code the same way (`src/sidecar/providers/mongodb/script/streamFeature.ts`).
SQL and Redis text goes to the server and runs no JavaScript in the app.

The worker holds no driver, client, store, token or secret of the sidecar. It starts with an empty
environment apart from `TZ`. Its `db` is a set of stand-ins (`scriptStubs.ts`): each call becomes
a message to the sidecar, which checks the method against a fixed list (`scriptSurface.ts`), runs
it through the guarded proxy above, and sends back the answer. The sidecar accepts only the
handles that run opened, and it bounds a run to 10,000 handles, 1,000 calls in flight and 501 log
messages. A message it cannot read ends the run.

`buildQuerySandbox` (`src/sidecar/providers/mongodb/script/sandboxGlobals.ts`) puts in the context: `db`, the shell
helpers, `fetch`, `crypto` and the other Web APIs in `getShellGlobals`, four tracked timers,
`faker`, `luxon`, `dayjs`, lodash, zod, `BSON` and a `console` that writes to the run's log. It puts
in no `process`, `require`, `module` or `Bun`, and `import()` of a module fails.

What this gives:

- **A script can always be stopped.** Stop, a newer run and the time limit end the worker with
  `terminate()`, even in a loop that never yields. They stay armed until the run settles, so they
  also end the `map` functions of a returned cursor, which run in the worker while the sidecar
  reads the result. An export of a query's results has no time limit, so only Stop ends its script.
  The run then waits for the calls already sent to the server, and each of them takes the stop
  signal. A call the driver gives no place for a signal, such as `db.admin().validateCollection`,
  is let go at the stop: the run ends at once, and the server may finish that call. The sidecar
  keeps answering while a script spins.
  The packaged smoke test checks a spinning script and a spinning `map` on the compiled binary.
  "ends on Stop, and another tab runs to its end while it spins" and "ends on Stop and at the
  deadline when the map of its returned cursor spins" in
  `tests/integration/routers/query/queryExecution.integration.test.ts` check the same from source.
- **A script cannot reach the sidecar's objects.** A host function's `.constructor` is the
  `Function` of the worker's realm, not the sidecar's. That route reaches the worker's `process`,
  `Bun` and `fetch`, and the worker holds nothing of the sidecar's.
- **A function where the server runs JavaScript crosses as its source**: `$where`, a `$function`
  body, the parts of `$accumulator`, and the functions of a `mapReduce` command
  (`scriptFunctions.ts`). A function whose source the server cannot run fails the run.

**It is not a sandbox.** Bun gives a worker no permission model. Through a host function's
`.constructor`, a script reaches the worker's `process.getBuiltinModule`, `fetch` and `Bun.spawn`.
A hostile script can still read and write the user's files, open connections and start programs.
`src/sidecar/providers/mongodb/script/__tests__/sandboxHostRealm.unit.test.ts` asserts this on each route, on purpose.

Who runs a script, and what each one reaches by name:

| Route | `fetch` by name | Through a host function |
|---|---|---|
| **The user**, from a tab | yes | the worker's files, network and processes |
| **A tab that runs on open** | withdrawn | the same |
| **An AI assistant**, with `query_execute` | withdrawn | the same |

- **The user.** The run keeps `fetch`.
- **A tab that runs on open.** `fetch` is withdrawn, every target is protected, and no confirm
  applies (`protectionOf` in `mongoQueryExecutor.ts`).
- **An AI assistant**, with `query_execute`. A fresh install sets the database tier to `ask`
  (`defaultMCPToolPolicy` in `src/shared/mcp/mcpApprovals.ts`), so the query opens in a tab and runs
  only when the user approves it. The approved run is the user's and keeps `fetch`
  (`providerApprovals.ts`). With the tier set to `allow`, an assistant's query runs unreviewed,
  without `fetch`, unless the target is protected (`src/sidecar/mcp/tools/query/mongoQueryExecute.ts`).
  **Allow is not yet defensible.** A withdrawn `fetch` raises the cost only: an assistant's script
  that a document steers can still reach the user's files, the network and programs through a host
  function. Set the tier to `allow` only for an assistant you trust as much as yourself.

## The MCP server

- It is off on a fresh install and listens on `127.0.0.1` (`src/sidecar/mcp/transport/mcpHttpHost.ts`). Its
  token is `nanoid(32)`, stored encrypted, and lasts until the user rotates it (`mcpSettings.ts`).
- The token goes in `Authorization: Bearer`, and every set-up snippet in the app sends it there,
  Codex's through `http_headers` in its `config.toml`. `?token=` is still taken, for a setup an
  earlier version gave. Neither form reaches the log or the AI activity trail
  (`tests/integration/mcp/transport/mcpTokenLog.integration.test.ts`).
- A request whose `Origin` is not loopback or the Tauri webview gets 403 before the token check
  (`src/sidecar/mcp/transport/mcpCors.ts`). A page on any loopback port passes it and still needs the token.
- Each call passes the tool switch, the access scope, the engine, write protection and the policy,
  in that order (`invokeTool` in `mcpToolCall.ts`, [mcp-gate](../.wiki/modules/mcp-gate.md)).

```mermaid
flowchart LR
  call([Tool call]) --> checks["Checks:<br/>1. the tool is on<br/>2. the target is in scope<br/>3. the engine has the tool"]
  checks -->|one fails| refused([Refused])
  checks -->|a write to a<br/>protected target| ask["You are asked"]
  checks -->|anything else| policy["Permission<br/>of the tool"]
  policy -->|Ask| ask
  policy -->|Allow, or<br/>a read tool| runs([Runs])
  ask -->|no answer<br/>or declined| refused
  ask -->|approved, and still<br/>on and in scope| runs
```

"Allow for this session" counts as Allow until the session ends, but never for a protected target.

- **The scope a new user gets.** A fresh install stores the scope "every connection", with the
  server off. The AI Access set-up opens with access limited to selected connections and none
  ticked. The set-up writes nothing until "Start AI access", which saves the scope and the tool
  switches with the enable in one settings write, so the assistant reaches only the connections
  the user ticks (`mcpModal.controller.ts`, `tests/clientIntegration/mcpAndUserModals.client.integration.test.ts`).
  A user who turns the limit off gives it every connection. A server that ran in this session and
  is turned off and on again keeps its stored scope.
- A stored scope the app cannot read reaches nothing, and a damaged entry takes its connection out
  of scope. The write and the read check the same schema (`src/sidecar/mcp/access/mcpScopeSchema.ts`,
  `src/shared/mcp/__tests__/mcpScopeMalformed.unit.test.ts`).
- A stored block list or tool policy the app cannot read acts at its strictest. A damaged list of
  tool switches turns off every tool, a damaged list of group switches turns off every group, and
  a damaged policy puts every Permissions row on Ask with no per-tool answer. A NULL column is one
  an older version never wrote. A save leaves a damaged column as it is until the user saves that
  setting again, and AI Access says which settings are damaged. The write and the read check the
  same schema (`src/sidecar/mcp/access/mcpSettingsSchema.ts`, `src/sidecar/mcp/access/__tests__/mcpSettingsMalformed.unit.test.ts`,
  `tests/integration/mcp/damagedSettings.integration.test.ts`).
- **A read never asks.** In its scope, an assistant samples documents with
  `mongodb_schema_analyze`, reads a Redis value with `redis_read_key` and reads a tab's code and
  result with `tab_get`, with no approval (`src/sidecar/mcp/toolInfo/toolRisk.ts`). `effectiveDecision` in
  `src/shared/mcp/mcpApprovals.ts` answers allow for a read whatever the policy says, and
  `src/sidecar/mcp/toolInfo/__tests__/toolTouches.unit.test.ts` checks it.
- A write to a protected target always asks, whatever the policy and the session trust say
  (`invokeTool` in `mcpToolCall.ts`, "asks anyway when the policy says allow" in
  `tests/integration/mcp/approval/approvalFlow.integration.test.ts`). An approved call checks the tool switch, the scope
  and the protection again when it runs (`approvalGate.ts`,
  `src/sidecar/mcp/approval/__tests__/approvalGateRecheck.unit.test.ts`). Switching a tool off or narrowing the scope
  rejects the waiting requests it no longer allows, and stopping the server expires all of them
  (`mcp.updateSettings`, `tests/integration/mcp/approval/reviewRevoked.integration.test.ts`). The claim of a query
  review checks AI Access, the tool switch and the scope again, so a review that reached the
  queue after the switch went off runs nothing either (`runAuthorization.ts`,
  `tests/integration/mcp/approval/reviewClaimBlocked.integration.test.ts`). No MCP tool
  answers an approval or writes the protection setting.
- The approval broker grants "allow for this session" in the same step that approves a waiting
  request, and only for a tool call that is not destructive and not into a protected target. A
  click on a request that expired, was declined or cancelled, or was answered in another window
  grants nothing (`resolve` in `src/sidecar/mcp/approval/approvalBroker.ts`,
  `src/sidecar/mcp/approval/__tests__/approvalTrust.unit.test.ts`).
- A saved tool policy drops the session trust of each tool whose permission row or per-tool answer
  changed (`forgetToolTrust`, called from `mcp.updateSettings`), so a tool set back to Ask asks on
  its next call. A narrower scope and write protection need no revoke, because both run before the
  policy step on every call (`tests/integration/mcp/approval/sessionTrustGrant.integration.test.ts`).
- The server sends fixed instructions (`src/sidecar/mcp/instructions.ts`). The sidecar enforces the
  rules they describe whatever the assistant does. A document that the assistant reads can hold
  text written to steer it, and the scope, the approval and the withdrawn `fetch` are the defence.
- An assistant can save a favorite without asking, because the *workspace* permission is Allow by
  default. The sidecar stores that an assistant saved it, and opening it runs nothing: the user
  reads the query and presses Run (`openFavorite` in `src/renderer/data/writes/favorites.ts`). A
  favorite whose text the user then saves opens as the user's own. A favorite saved before 3.0.0
  has no such mark, because no earlier version recorded who saved it.
- What a tool returns goes to the AI client, and from there wherever that client sends it.

## Updates

- The updater reads `latest.json` from the GitHub release (`src-tauri/tauri.conf.json`). The
  manifest is not signed. It names each file and that file's minisign signature, and Tauri's
  updater plugin installs a file only when the signature verifies against
  `plugins.updater.pubkey`. No test in this repository checks the plugin's side.
- On Linux the plugin replaces an AppImage, or installs a deb with `dpkg -i` after a password
  prompt. Any other Linux package gets a link to the release page, and the app installs nothing
  (`src/sidecar/platform/installKind.ts`).
- The release workflow checks each updater file against the same key before it publishes
  (`verify-draft` in [`RELEASING.md`](../RELEASING.md), `scripts/lib/release/minisign.ts`). A release
  holds a `.sig` for the updater files only, and any other `.sig` stops it.
- A user checks a download with `SHA256SUMS` and the build attestation, not with a `.sig`
  ([`SECURITY.md`](../SECURITY.md#check-a-download)).
- The macOS `.dmg` builds are signed and notarized. The Windows installers are not code-signed.
- A dependency version must be at least 7 days old before the project takes it, so a compromised
  release has a week to be found first. `bunfig.toml`, Dependabot's `cooldown` and the
  `lint:deps-age` gate in CI enforce it.

## Build and release pipeline

- A pull request runs `.github/workflows/ci.yml`, in the version that the pull request contains.
  GitHub gives a run from a fork, and a Dependabot run, a read-only token and no secrets. The
  workflow reads no secret, and each job asks for `contents: read` at most. No checkout keeps the
  token in `.git/config`. A maintainer approves each run of a pull request from outside the
  project.
- No workflow uses `pull_request_target`, `workflow_run` or `issue_comment`. Those triggers run
  with secrets and a write token on input that a pull request controls.
- `.github/workflows/release.yml` runs on a `v*` tag. Its secrets are in the environments
  `release-signing`, `updater-signing`, `publish` and `distribution`, which accept only `v*` tags. The tag rulesets
  let only the owner create such a tag, and `publish` waits for a maintainer's approval.
- The release jobs restore nothing from the Actions cache, because a run on `main` writes the
  cache that a tag run reads. They download only the artifacts of their own run.
- No release job runs dependency code next to a write or OIDC token. `assemble` installs the
  dependencies and builds the SBOMs with a read-only token, then hands the folder on as one
  artifact. `draft` holds `id-token: write` and `contents: write`, installs nothing, and runs only
  pinned actions and `scripts/release/release-draft.ts`. That script, like the ones `verify-draft` and
  `publish` run, imports only Bun and repository files, and each runs under `bun --no-install`.
- The updater serves the release GitHub marks latest, so it must never move to an older version.
  `publish` checks again, in the step that publishes, that the version is newer than every
  published final release. A failed read of GitHub stops it. The publish jobs of all tags run one
  at a time, in one concurrency group.
- `bun run lint:workflows` (`scripts/checks/workflow-lint.ts`) fails CI when a workflow breaks one of
  these rules. The repository settings that GitHub holds, such as the tag rulesets and the approval
  of outside runs, are listed in [`RELEASING.md`](../RELEASING.md#one-time-github-set-up). Only the
  owner can check those.

What the pipeline does not stop:

- The updater key never meets dependency code, and `bun run lint:workflows` holds the rule for
  `sign-updates` (`scripts/checks/workflow-lint.ts`). Every installed app trusts the key's public half and
  cannot drop it, so it is the key that matters most. The build legs sign with a throwaway key.
  `sign-updates` holds the real key in its own environment, installs nothing, checks each
  updater file against the SHA-256 its leg recorded, and signs with
  `scripts/release/release-sign-updates.ts`, which imports only Bun and repository files.
- Merged code runs with the Apple signing secrets. Each macOS leg runs `scripts/`, the
  `package.json` scripts, `src-tauri/build.rs` and the build code of every dependency, in the job
  that holds the Apple certificate and notary key. `tauri build` signs and notarizes inside the
  same run that builds, and moving that out is not tested without a Mac runner. A step without a secret does not help: a process it leaves behind
  can read the environment of a later step in the same job. Review before the merge, the tag
  rulesets, the approval on `publish` and the 7-day dependency age rule are the controls. An
  attestation shows where a file was built, not that its code is harmless.
- `bun install` runs the install scripts of the dependencies that Bun trusts by default. In this
  tree they are `esbuild`, `kerberos`, `ssh2` and `cpu-features`.
- A compromised dependency in `build` or `assemble` can change the files that `draft` later
  attests and `sign-updates` signs, because it runs in the jobs that make them. The attestation
  and the updater signature then prove where the files were built, not that the dependency was
  honest. It cannot take the updater key with it.

## Telemetry

Only an official build sends telemetry: `scripts/release/build-server.ts` bakes `MIXPANEL_TOKEN`, and with
no token `src/sidecar/telemetry/telemetryService.ts` sends nothing ("uses the no-op provider when no
token is configured" in `src/sidecar/telemetry/__tests__/telemetryService.unit.test.ts`). It is off on a new
install. The switch "Anonymous usage analytics", in the settings drawer and on the first-run screen,
turns it on, and turns it off after one last event that records the opt-out. An install from before
3.0.0 keeps its stored setting, which was on by default. The events hold no query text, no names of databases,
tables or collections, no data and no credentials. [`PRIVACY_POLICY.md`](../legal/PRIVACY_POLICY.md)
lists each group of events.

## Known limits

- The MongoDB script context is not a sandbox. A script reaches the files, the network and the
  programs of the user from its worker, through a host function.
- On quit, the shell gives the sidecar 1.5 seconds to stop, then kills it (`SHUTDOWN_GRACE` in
  `src-tauri/src/sidecar.rs`). A write still in flight then keeps the receipt it had. The next
  start settles it as unknown when it may have reached the server, and as rolled back when its
  transaction's `COMMIT` never went out.
- With the database tier set to `allow`, an assistant's MongoDB query runs unreviewed in that
  context. Allow is not yet defensible: a withdrawn `fetch` raises the cost only.
- An assistant reads anything in its scope with no approval.
- On macOS and Linux the tRPC server takes an origin from this machine, a custom scheme and
  `null`, until the webview's origin there is measured. Its token and the
  `Host` check are the gate for those.
- The MCP server still takes its token in `?token=`, so an AI client set up by an earlier
  version keeps working. Every snippet the app gives sends it in a header, and neither form is
  logged.
- The Content Security Policy allows inline styles, and a script that runs in the renderer holds
  the token.
- With no credential store, a stored credential's key comes from the same database. Database
  passwords are kept for the session unless the user chooses to store them; the SSH password, the
  other connection secrets and the MCP token are stored either way.
- On Linux, any process of the user can read the key from the Secret Service with no prompt.
- Query text, results, saved queries, logs and the MCP activity trail are stored unencrypted.
- On Windows the app sets no file permissions of its own.
- Write protection does not limit reads.
- The MCP token lasts until the user rotates it, and the AI client stores a copy.
- The update manifest is not signed. The files it names are.
- Merged code and its dependencies run with the Apple signing secrets at release time. The
  updater key stays out of every job that runs them.
- The Windows installers are not code-signed.
