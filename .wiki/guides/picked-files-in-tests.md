---
title: How to test a route that takes a picked file
type: guide
covers:
  - tests/helpers/testApp.ts @afe7bde690c1
  - scripts/lib/appSidecar.ts @8ed6748e65bb
  - tests/clientIntegration/harness.ts @883437db8db0
  - tests/integration/workers/grantedRoutes.integration.test.ts @539ae816415a
edges:
  - {type: documented-in, target: ../flows/dialog-grant.md}
  - {type: related, target: testing.md}
last_verified: 2026-12-22
confidence: high
---

# How to test a route that takes a picked file

A route that reads or writes a file takes a **grant** and no path. A grant is the token that the
sidecar gives out for a file that the user picked in a native dialog
([dialog-grant](../flows/dialog-grant.md)). A test has no dialog, so each kind of test gets its grants
from a helper.

| Test | How it gets a grant |
|---|---|
| Sidecar integration test | `createTestApp` in `tests/helpers/testApp.ts` builds one `DialogGrants` and passes it to `getRouter`. Call `app.grant(path, purpose)`. The store itself is `app.dialogGrants`. |
| Script or check that starts a real sidecar | `Sidecar.grant(path, purpose)` in `scripts/lib/appSidecar.ts` sends `POST /host/dialog-grant` with the host secret, as the shell does. `readyFromLine` reads the secret from `SERVER_READY`, and stops the boot with an error when the line has none. |
| Client integration test | `withGrants` in `tests/clientIntegration/harness.ts` wraps the fake dialog. Each path that the fake answers gets a real grant from the sidecar. A root from `openDetachedRoot` gets the same wrap. |

The purpose is `read`, `write` or `directory`. It must match the one the route asks for, in the table
of [dialog-grant](../flows/dialog-grant.md#which-routes-redeem-a-grant). A write grant works once, so
take a new one for each export.

## Add a route that takes a grant

Add the route to `tests/integration/workers/grantedRoutes.integration.test.ts`, which holds the MongoDB
export and import routes. It checks that each route refuses an unknown grant and a grant of another
purpose before any file or operation. Spies on `node:fs` and `node:fs/promises` show that a refused
route touches no path that the request names.
