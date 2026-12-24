/**
 * The `@renderer/platform/client` stand-in, installed by `main.ts`'s `mockSidecarTransport` plugin by
 * redirecting the file (an alias loses to the project's `@renderer` alias; `main.ts` explains). The
 * real client throws until `initBridge()` runs and has no transport seam, and every controller
 * reaches the sidecar through `ctx.deps.trpc`, so swapping this module is enough.
 *
 * `setMockWorld` runs before the root is built, because the root subscribes the queries;
 * `decorators.tsx` does that per story. No transformer: the link returns the literal values, so
 * fixtures spell BSON as EJSON (`{$oid: …}`), as the wire does.
 */
import type { AppRouter } from '@shared/appRouter';
import { createTRPCProxyClient, type TRPCLink } from '@trpc/client';
import type { AnyRouter } from '@trpc/server';
import { createMockLink, type MockWorld } from './trpc';

let world: MockWorld = {};

/** Replace every answer the mock sidecar gives. Called once per story, before its root exists. */
export function setMockWorld(next: MockWorld): void {
  world = next;
}

const mockLink: TRPCLink<AnyRouter> = createMockLink(() => world);

/** Shaped like the real export, so nothing in `logic/` can tell the difference. */
export const trpcClient: ReturnType<typeof createTRPCProxyClient<AppRouter>> =
  createTRPCProxyClient<AppRouter>({ links: [mockLink] });
