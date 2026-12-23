---
title: refetchConnections() resolves on the request, so the next line is a race
type: pitfall
covers:
  - tests/clientIntegration/connectionModal.client.integration.test.ts @6f54098f65cf
  - src/renderer/app.controller.ts @e9dbc6ffdcb5
  - src/renderer/features/sidebar/sidebar.controller.ts @61d1ad64b796
  - src/renderer/features/sidebar/sidebar.inputs.ts @9f58cf0a46c2
edges:
  - {type: related, target: olas-refetch-rejects.md}
  - {type: related, target: tests-that-cannot-fail.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# `refetchConnections()` resolves on the request, so the next line is a race

This page is for a client integration test that reads the connection list after a refetch.
`harness.root.api.refetchConnections()` resolves when the request settles. Another reader of that
query, such as `harness.root.api.connections` behind the `rowNow()` and `enterpriseRow()` helpers,
catches up on the notification behind it. So a read on the next line is a race that a fast machine
wins and CI loses.

Wait for the value you expect, not for the request:

```ts
await waitFor(() => rowNow()?.replicaSetName === 'rs0', …);
```

A case that asserts a row is unchanged is the exception. After a FORBIDDEN save or a failed edit, a
stale read passes for the right reason, and no `waitFor` can express "nothing happened". Such a case
under-tests: a write could slip past a pre-write read. Reading the row back over the wire
(`waitForServer`) would close it. Each such site in `connectionModal.client.integration.test.ts`
carries its reason.

## A later refetch supersedes the awaited one

olas `refetch()` aborts the fetch in flight and starts a new one. The sidebar's quiet re-check of an
open connection (`recheckAfterConnect`) can supersede a handler's refetch. `refetchConnections` in
`app.controller.ts` resolves once fresh data has landed, because olas answers a superseded call
with the newer fetch's outcome. See [olas-refetch-rejects](olas-refetch-rejects.md).

A test that reads a value after a toast still waits for the value: wait for the row's `sizeStats`,
then read the menu.

## How to find the sites

The code calls `harness.root.api.refetchConnections()` and `enterprise.root.api.refetchConnections()`,
so a grep for `await refetchConnections(` finds none. Grep for the method name alone, and expect
comments among the matches:

```sh
grep -n 'refetchConnections()' tests/clientIntegration/connectionModal.client.integration.test.ts
```

