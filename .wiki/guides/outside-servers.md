---
title: Security: which outside servers the app calls, and how to turn each off
type: guide
covers:
  - src/renderer/hooks/useAutoUpdater.ts @94aee60bcfac
  - src/renderer/platform/updater.ts @c4cd0b894fd3
  - src/sidecar/system/releaseNotes.ts @9a753e2fc6ce
  - src/sidecar/system/remoteImages.ts @92eb2a5757c7
  - src/sidecar/telemetry/telemetryService.ts @c3d2dcf197fd
  - src/sidecar/telemetry/providers/mixpanelProvider.ts @9c631dc82323
  - src/sidecar/platform/dnsSetup.ts @1fadc8b91ec7
  - src/sidecar/providers/mongodb/atlas/atlasApiClient.ts @a97d832da255
  - src/sidecar/providers/mongodb/auth/oidc/oidcFlow.ts @eb17eb576b54
  - src/sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy.ts @a66bea1a7067
edges:
  - {type: related, target: ../decisions/webview-content-security-policy.md}
  - {type: related, target: ../decisions/known-gaps-left-open.md}
  - {type: uses, target: ../modules/telemetry.md}
last_verified: 2026-12-22
confidence: high
---

# Security: which outside servers the app calls

Start here for a security question. This page lists each server the app can call apart from the ones
you connect to, and links the pages that hold the rest.

- **Report a hole** in private, as [`SECURITY.md`](../../SECURITY.md) says. Do not open a public issue.
- **What the app protects, from whom, and its known limits**:
  [`docs/security-model.md`](../../docs/security-model.md).
- **What the telemetry holds**: [`legal/PRIVACY_POLICY.md`](../../legal/PRIVACY_POLICY.md).

The trap: the window itself can reach no outside server, because its Content Security Policy refuses
one. A new call goes in the sidecar and gets a row here.

## What the app calls by itself

| Server | When | Turn it off |
|---|---|---|
| `github.com`, for `latest.json` and then the installer | 5 seconds after the start, and when the user presses Check for Updates. The download starts when the user installs. A Linux package other than the deb downloads nothing: the app opens the release page in the browser. | The switch "Automatic updates" stops the check at the start. The button always checks. A Flatpak, snap, Microsoft Store or Mac App Store install never checks. |
| `api.github.com`, for the release notes | The first start after an update, and again at each start until it succeeds. | No switch. |
| `api.mixpanel.com`, for telemetry | While the app is used. Only an official build has the token. It is off on a new install. | The switch "Anonymous usage analytics". One last event records the switch-off. |
| `8.8.8.8`, `1.1.1.1` and `8.8.4.4`, for DNS | A `mongodb+srv` address, whose SRV and TXT names go to these servers, and a Kerberos host name lookup. | No switch. Use a plain `mongodb://` address. See [bun-dns-srv-lookups](../pitfalls/bun-dns-srv-lookups.md#what-the-fix-costs). |

Both switches are in the settings drawer, under Preferences. The telemetry service works out a rough
place from the address of the request. A source run sends no telemetry unless `MIXPANEL_TOKEN` is in
its environment or its `.env`.

## What a connection or a click calls

| Server | When | How to avoid it |
|---|---|---|
| `cloud.mongodb.com`, the Atlas Administration API | The user stores Atlas credentials, or opens users and roles on an Atlas cluster that has them. | Delete the stored Atlas credentials. |
| The identity provider that the MongoDB server names | A connection with OIDC signs in, or renews its token. It must use `https`, except on this computer. | Use another authentication method. |
| AWS sign-in services, or the metadata address of the machine | A connection with AWS IAM and no key of its own. The AWS SDK then looks for credentials. | Enter an access key in the connection. |
| The host of an image in a Markdown preview | The user presses Load on that image. | Do not press Load. |
| Any address | The user's own MongoDB script calls `fetch`. | A run that starts on open, and an assistant's unreviewed query, get no `fetch`. The script context is [not a sandbox](../../docs/security-model.md#the-mongodb-script-context). |

The servers of a connection, its SSH server and its proxy get what the connection needs. A link, the
OIDC sign-in page and the report e-mail open in the system's own browser or mail program.

## What it does not call

- **No crash reports.** The code has no crash reporter. Errors go to the logs on the machine
  ([where they are](run-and-debug.md#where-the-logs-are)), and the diagnostics file is saved where the
  user picks.
- **No CDN.** The editor, its workers and the fonts are files of the app.
- **No AI service.** The MCP server only listens, on `127.0.0.1`, and is off on a fresh install. What
  an assistant reads goes to its own client, and from there wherever that client sends it. See
  [mcp-transport](../modules/mcp-transport.md).

## How to add a call

1. Make the read in the sidecar, with a time limit, a size limit and no credential it does not need.
   `releaseNotes.ts` is the model.
2. Leave the window's policy as it is. `tests/rules/renderer/rendererNetworkGuard.unit.test.ts` fails on an
   address in the renderer that its allow-list does not name.
3. Add a row to this page, and to `docs/security-model.md` when it changes a statement there.

## Related

- [webview-content-security-policy](../decisions/webview-content-security-policy.md): what the window may load.
- [sidecar-auth-token](../decisions/sidecar-auth-token.md): who may call the local server.
- [password-storage](../modules/password-storage.md): how a saved password is kept.
- [write-protection](../modules/write-protection.md): what stops a destructive query.
- [known-gaps-left-open](../decisions/known-gaps-left-open.md): the risks the project accepted.
