# Map: the app's shape

The three runtimes, how they start and talk, and how the sidecar is laid out. Each line is one page
and the question it answers. Back to [the router](../index.md).

## Start here

- [overview](../overview.md): what are the parts of the app, how do they talk, and which page covers each?
- [glossary](../glossary.md): what do profile, provider, operation, controller, bridge or olas mean here?
- [symptoms](../guides/symptoms.md): I see an error message or something odd. Which page explains it?
- [run-and-debug](../guides/run-and-debug.md): how do I run the app, and where are its logs, store and inspector?
- [outside-servers](../guides/outside-servers.md): which outside servers does the app call, and how to turn it off?
- [how-to](../guides/how-to.md): which files do I edit to add X, and how do I run one engine's tests?
- [architecture-stack](../decisions/architecture-stack.md): why Tauri, a Bun sidecar and React, and what does each one buy?
- [no-release-switches](../decisions/no-release-switches.md): can a build leave an engine or a write out?
- [known-gaps-left-open](../decisions/known-gaps-left-open.md): which risks to data or secrets were accepted, and why?
- [questions](../questions.md): which open questions wait for a person, and what answer is recommended?

## Start-up and the link between the runtimes

- [sidecar-bootstrap](../modules/sidecar-bootstrap.md): how does the sidecar boot, serve tRPC, shut down and notice an orphan?
- [sidecar-startup](../flows/sidecar-startup.md): what blocks between the sidecar's start and `SERVER_READY`, and what runs later?
- [renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md): how does the renderer find the sidecar's port and token?
- [tauri-shell](../modules/tauri-shell.md): what does the Rust shell do, and how does it start and stop the sidecar?
- [trpc-over-http-not-tauri-ipc](../decisions/trpc-over-http-not-tauri-ipc.md): why does the renderer talk to the sidecar over HTTP and not Tauri IPC?
- [sidecar-auth-token](../decisions/sidecar-auth-token.md): how does a per-launch Bearer token keep other local programs out?
- [webview-content-security-policy](../decisions/webview-content-security-policy.md): what is the window's CSP, and how do I change it?
- [lightweight-trpc-transformer](../decisions/lightweight-trpc-transformer.md): which types survive a tRPC call, and why Date only?
- [dialog-grant](../flows/dialog-grant.md): how does a file picked in a dialog reach the sidecar, and which routes take a grant?
- [mac-app-store](../modules/mac-app-store.md): what differs in the Mac App Store build, and how does it keep file access?
- [boot-critical-path](../decisions/boot-critical-path.md): what may load before the first frame, and how does the build enforce it?
- [sidecar-trim](../decisions/sidecar-trim.md): why is the sidecar compiled with `--trim`, and what checks it?

## The sidecar's layout

- [api-composition](../modules/api-composition.md): which file holds a tRPC route, and which middlewares run on each call?
- [how-to-sidecar](../guides/how-to-sidecar.md): how do I add a procedure, a file format, a column or a table?
- [router-factory-dependency-injection](../decisions/router-factory-dependency-injection.md): why are routers factories with injected dependencies?
- [models](../modules/models.md): which model owns which surface, and what backs it?
- [services](../modules/services.md): which service does what, and which domain page holds it?
- [main-utils](../modules/main-utils.md): what is in `platform/`: logger, paths, DNS setup, encryption, pool, event bus?
- [shared](../modules/shared.md): what does `src/shared/` hold for both the sidecar and the renderer?
- [event-bus-atomic-events](../decisions/event-bus-atomic-events.md): how do events reach each window, and why one flat union?
- [console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md): why is `console.log` banned in the sidecar?
- [bun-bson-v8-snapshot](../pitfalls/bun-bson-v8-snapshot.md): why is `bunV8Shim.ts` the sidecar's first import?
- [windows-zombie-children](../pitfalls/windows-zombie-children.md): what stops orphan sidecars and workers on Windows?

## Telemetry

- [telemetry](../modules/telemetry.md): where are the telemetry provider, the bucketing and the no-PII rules?
- [provider-agnostic-telemetry](../decisions/provider-agnostic-telemetry.md): why a provider interface, and how is personal data kept out?
- [telemetry-tracking](../guides/telemetry-tracking.md): which events does the app send, with which buckets?
