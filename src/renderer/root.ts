/**
 * Constructs the olas root. A factory, not a module-scope `createRoot(...)`: `main.tsx` must finish
 * `initBridge()` before any tRPC client exists (hence the lazy `client.ts`), and a root built at
 * import would fire queries before the sidecar port is known. Callers create it once after
 * bootstrap, in the same `useState(() => …)` pattern `trpc.tsx` uses. One root per document; each
 * detached window (`index.html#/detached/{tabId}`) has its own root and cache.
 */

import {
  createRoot,
  type ErrorHandler,
  isAbortError,
  queryEngine,
  type Root
} from '@kontsedal/olas-core';
import { QUERY_DEFAULTS } from '@renderer/data/queries/defaults';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import { trpcClient } from '@renderer/platform/client';
import type { AppDeps } from '@renderer/platform/deps';
import { createAppEvents } from '@renderer/platform/events';
import {
  confirmService,
  drawerService,
  featureVisibilityService,
  keybindingsService,
  modalService,
  passwordPromptService,
  themeService,
  tipsService,
  toastService
} from '@renderer/platform/services';
import { mutationReviewService } from '@renderer/platform/services/mutationReview';
import { pendingWritesService } from '@renderer/platform/services/pendingWrites';
import {
  clipboardService,
  diagnosticsService,
  dialogService,
  editorBufferService,
  formatterService,
  healthService,
  kvService,
  openerService,
  platformService,
  searchWorkerService,
  updaterService
} from '@renderer/platform/services/platform';
import { logger } from '@renderer/utils/logger';
import { createCommandPort } from '@renderer/workspace/providers/commandPort';
import { type AppApi, appController } from './app.controller';
import { type DetachedApi, detachedController } from './detached.controller';

export interface CreateDetachedRootOptions {
  /**
   * The tab this detached window owns, parsed from its `#/detached/{tabId}` hash by `main.tsx`.
   * Threaded into the controller via `deps` because `createRoot` takes no props.
   */
  tabId: string;
  /**
   * Deps over the window's own (a test seam, as `createAppRoot`'s `depsOverrides`): the client
   * integration harness builds a detached root over its own client to the test sidecar.
   */
  deps?: Partial<AppDeps>;
}

/**
 * Assemble the deps once. `detachedTabId` is the only difference between the
 * two roots: `null` for the main window, the owned tab for a detached one. Every
 * service is a module singleton shared across both.
 */
function buildDeps(detachedTabId: string | null): AppDeps {
  return {
    trpc: trpcClient,
    events: createAppEvents(),
    toast: toastService,
    modals: modalService,
    confirm: confirmService,
    passwordPrompt: passwordPromptService,
    mutationReview: mutationReviewService,
    tips: tipsService,
    keybindings: keybindingsService,
    drawer: drawerService,
    features: featureVisibilityService,
    theme: themeService,
    diagnostics: diagnosticsService,
    clipboard: clipboardService,
    dialog: dialogService,
    formatter: formatterService,
    opener: openerService,
    updater: updaterService,
    platform: platformService,
    editorBuffer: editorBufferService,
    kv: kvService,
    searchWorker: searchWorkerService,
    health: healthService,
    log: logger,
    pendingWrites: pendingWritesService,
    // A fresh port per root: the root controller installs its own command owner.
    commands: createCommandPort(),
    now: () => Date.now(),
    detachedTabId
  };
}

/**
 * Single sink for uncaught errors out of effects, mutations, caches, emitter handlers and
 * controller construction. Without it they are swallowed. Shared by both roots.
 */
export const onRootError: ErrorHandler = (err, context) => {
  // A cancelled request is not a failure. Olas aborts a fetch that a newer fetch supersedes, on
  // `cancel()` before an optimistic write, and when an entry or its root is disposed; the abort
  // link names every aborted tRPC call `AbortError` (`trpcLinks.ts`).
  if (isAbortError(err)) return;
  logger.error('olas: uncaught controller error', err, {
    kind: context.kind,
    controllerPath: context.controllerPath.join(' > ')
  });
};

/**
 * Register the root for bound query operations, or dispose it. `registerRootQueries` refuses a
 * second live root on one tRPC client; the root is already built and running its queries by then,
 * so it is torn down rather than left alive to make the queries' own helpers ambiguous.
 */
function registerOrDispose(trpc: AppDeps['trpc'], root: Root<unknown>): void {
  try {
    registerRootQueries(trpc, root);
  } catch (err) {
    root.dispose();
    throw err;
  }
}

/**
 * `depsOverrides` is the integration-test seam and nothing else: that suite builds this same root
 * with a REAL tRPC client pointed at a test sidecar and fake platform capabilities (dialog,
 * clipboard, kv, searchWorker, …) in place of the ones that need a Tauri host. `ctx.deps` is the
 * mock boundary, so the boundary is passed in rather than reached around with module mocks. The
 * app calls this with no argument.
 */
export function createAppRoot(depsOverrides?: Partial<AppDeps>): Root<AppApi> {
  const deps = { ...buildDeps(null), ...depsOverrides };
  const root = createRoot(appController, {
    deps,
    queries: queryEngine({ defaults: QUERY_DEFAULTS }),
    onError: onRootError
  });
  registerOrDispose(deps.trpc, root);
  return root;
}

/**
 * The minimal root for a detached window — `detachedController` owns just the one tab, not the
 * full app shell. Same deps and query defaults as the main root; the tab id is threaded through
 * `deps.detachedTabId`.
 */
export function createDetachedRoot({
  tabId,
  deps: depsOverrides
}: CreateDetachedRootOptions): Root<DetachedApi> {
  const deps = { ...buildDeps(tabId), ...depsOverrides, detachedTabId: tabId };
  const root = createRoot(detachedController, {
    deps,
    queries: queryEngine({ defaults: QUERY_DEFAULTS }),
    onError: onRootError
  });
  registerOrDispose(deps.trpc, root);
  return root;
}
