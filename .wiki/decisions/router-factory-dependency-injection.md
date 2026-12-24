---
title: Each tRPC router is built by a function that takes its dependencies as arguments
type: decision
covers:
  - src/sidecar/api.ts @597ad878d75c
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/connections/connectionTree.ts @787e54f07388
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
edges:
  - {type: related, target: ../modules/api-composition.md}
last_verified: 2026-12-22
confidence: high
---

# Each tRPC router is built by a function that takes its dependencies as arguments

The sidecar's routers import no shared `db` or service. Each one receives what it needs as an
argument, so a test can pass fakes. Read this page before you add a router. `getRouter` in
`src/sidecar/api.ts` composes the sidecar's tRPC router from group files, one a domain, and each
group mounts its sub-routers. Each sub-router is built by a `create<Name>Router(deps)` factory
function, with all dependencies passed explicitly.

## The shape

```ts
// In api.ts
export const getRouter = (deps: RouterDependencies) => {
  const shared = sharedOf(deps);
  return router({
    ...connectionRouters(deps, shared),
    ...queryRouters(deps, shared),
    // ... one group per domain
  });
};

// In query/queryRouters.ts, beside the query routers.
export function queryRouters(deps: Pick<RouterDependencies, 'runtime' | 'workspaceModel' | ...>, shared: SharedDeps) {
  return {
    tab: createTabsRouter({ workspaceModel: deps.workspaceModel, queryRunCoordinator: deps.runtime.queryRunCoordinator, ... }),
    // ...
  };
}
```

## Why

- **No global singletons.** Every service, model and repository is constructed in `app.ts` or in the provider runtime (`createProviderRuntime`), and threaded down. No module exports a `db` to import.
- **Testability.** A test can call a router with fake deps alone. It needs no SQLite and no MongoDB.
- **Lifecycle clarity.** The shared pools (`connectionPool`, `monitoringClientPool`, `sshTunnelManager`) belong to the provider runtime that `app.ts` builds once and passes to `getRouter`. `runtime.dispose()` closes them at shutdown, so graceful shutdown closes everything. `getRouter` registers no cleanup.
- **Type-checked composition.** TypeScript catches missing deps at the call site instead of at runtime.

## Trade-offs

- Verbose. A new router is listed by hand in its group file, such as `src/sidecar/query/queryRouters.ts`, and a new dependency goes through the call chain. The steps are in [how-to-sidecar](../guides/how-to-sidecar.md#a-trpc-procedure-end-to-end).
- `RouterDependencies` grows with each feature. Each group of routers names the part it takes with a `Pick`, so a reader sees what one domain needs.
- Mitigated by the fact that all deps are typed and the IDE flags missing ones.

## Convention

Every router factory:
1. Receives a single object of typed deps, declared as an interface beside it (`ConnectionTreeDeps`, `TabsDeps`). `createTelemetryRouter()` needs none and takes no argument.
2. Returns the result of `router({...})`.

## Where the code is

- `src/sidecar/api.ts` — the composition root.
- `src/sidecar/app.ts` — service/model construction and lifecycle wiring.
