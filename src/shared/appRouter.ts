/**
 * The tRPC router type, and the one module in `shared/` that reaches into `sidecar/`.
 *
 * A tRPC client is typed by its server's router, so this import is not avoidable. It lives here,
 * not in `shared/types.ts`: that barrel is imported by every renderer module, sidecar module and
 * test, and `sidecar/api.ts` imports it back. The only modules that take on the dependency are the
 * two that build a tRPC client.
 */

import type { getRouter } from '../sidecar/api';

export type AppRouter = ReturnType<typeof getRouter>;
