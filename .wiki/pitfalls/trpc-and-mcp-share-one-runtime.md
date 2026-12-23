---
title: tRPC and MCP share one provider runtime
type: pitfall
covers:
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/api.ts @597ad878d75c
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
edges:
  - {type: related, target: ../modules/mcp.md}
  - {type: related, target: ../modules/sidecar-bootstrap.md}
  - {type: related, target: ../modules/providers.md}
  - {type: related, target: ../decisions/router-factory-dependency-injection.md}
last_verified: 2026-12-22
confidence: high
---

# tRPC and MCP share one provider runtime

The sidecar answers two kinds of client: the renderer over tRPC, and AI assistants over MCP. Both
use the same service objects. Read this page before you add a service or a model that either one
needs. The trap: a field added to one transport's wiring only is missing from the other, and
TypeScript does not always say so.

`createProviderRuntime` in `src/sidecar/providers/providerRuntime.ts` builds one service graph.
`startRuntime` in `app.ts` builds it once. `buildTransports` passes it to `getRouter` as `runtime`,
and `mcpDependencies` reads the same object. The disposal stack of `app.ts` calls
`runtime.dispose()` once. See [modules/providers-runtime](../modules/providers-runtime.md).

So tRPC and MCP share one `QueryRunCoordinator`, one `ApprovalBroker`, one `features` map, one
`ProviderCatalogService`, one tunnel manager, one `ConnectionPool`, one `MonitoringClientPool` and
one SQL provider table (`runtime.sqlProviders`). State that a service holds in memory is visible to
both transports. A second graph would mean a second set of tunnels that no shutdown path closes.

## Rules

- **A dependency outside the runtime needs two wires.** `getRouter` takes its models and settings as
  parameters, and `mcpDependencies` builds the `MCPDependencies` object field by field. A model that
  both transports need must reach both places. TypeScript flags a missing field on
  `MCPDependencies`, but not a field that you added to only one side.
- **A write rule goes into a service that both transports call.** A check that each transport runs
  on its own lets two concurrent creates both pass it. `runtime.profileService` runs the name check
  in one critical section. See [modules/providers](../modules/providers.md).
- **A new MongoDB service goes into the runtime, not into one transport.** Add it to
  `createProviderRuntime` and to the `ProviderRuntime` interface. Add it to `MCPDependencies` only if
  a tool uses it. For example, `importService` and `generateService` are not in `mcpDeps`, and the
  clone tools use `catalogModel`, which `mcpDependencies` passes.
- **Stopping the MCP server must not dispose the runtime.** `MCPHttpHost.stop`
  (`src/sidecar/mcp/transport/mcpHttpHost.ts`) stops the listener and the sessions, and cancels the
  running operations that an assistant started unattended under the generation it ends. It touches
  no user run, no approved run, no pooled client and no tunnel. Only the disposal stack of `app.ts`
  disposes the runtime, at shutdown or after a failed start. See [modules/mcp](../modules/mcp.md).
- **A module singleton is still one copy.** The session registry is a module singleton. The approval
  broker is not: `createProviderRuntime` makes it with `createApprovalBroker()`, and the mcp router,
  the providerApprovals router, the tabs router, `MCPDependencies` and the tools take it from their
  deps. The runtime's dispose calls `approvalBroker.dispose()`. A test app reads it from
  `runtime.approvalBroker`, and `tests/helpers/testApp.ts` clears it with `clearForTests()`.
- **A test builds its own runtime.** `tests/helpers/testApp.ts` builds one for each test app, and
  `app.cleanup()` disposes it. No module getter exists, so a test takes `app.runtime`.

## How to spot a regression

- `grep -rn "new SSHTunnelService\|new MongoClientFactory\|new ConnectionPool" src/sidecar` finds
  each constructor once outside the tests: `SSHTunnelService` in `providerRuntime.ts`, and `MongoClientFactory` and
  `ConnectionPool` in `providers/mongodb/mongodbRuntime.ts`. Another hit means a second owner.
- A shutdown path that closes a tunnel manager or a pool outside `dispose()` means a second owner.

## Related

- [modules/providers](../modules/providers.md): the runtime, its owners and its disposal order.
- [modules/sidecar-bootstrap](../modules/sidecar-bootstrap.md): where `app.ts` builds and disposes it.
- [modules/mcp](../modules/mcp.md): why MCP has its own HTTP server.
- [decisions/router-factory-dependency-injection](../decisions/router-factory-dependency-injection.md): the DI pattern.
