/**
 * The integration harness: one real controller tree, one real sidecar.
 *
 *     const it = await createIntegrationHarness();
 *     const conn = await it.trpc.connections.create({ … });   // real HTTP, real SQLite
 *     await it.root.api.refetchConnections();  // olas 1.x: the root is a handle, the api is `.api`
 *     expect(it.root.api.connections.peek()).toHaveLength(1);
 *     await it.dispose();
 *
 * What is real: `createAppRoot()` — every controller, olas query and mutation,
 * the event bus, the query defaults — plus the sidecar over HTTP with its own
 * SQLite file. What is faked: the platform capabilities and the three
 * React-published UI services (`fakeDeps.ts`).
 *
 * **One sidecar per test FILE, one root per test.** Booting the sidecar costs
 * seconds; constructing a root costs nothing, and a fresh root per test is what
 * keeps caches and signals isolated. `startSharedSidecar()` in a `beforeAll`
 * plus `createIntegrationHarness()` per test is the intended shape — but each
 * root's tree writes into the SAME sidecar DB, so a test that must not see
 * another's rows creates its own sidecar with `{ isolate: true }`.
 */
import type { AppDeps } from '@renderer/platform/deps';
import type { DialogService } from '@renderer/platform/services/platform';
import { createAppRoot, createDetachedRoot } from '@renderer/root';
import { type Sidecar, startSidecar } from '../../scripts/lib/appSidecar';
import { createFakeDeps, type FakeDeps } from '../helpers/client/fakeDeps';
import { createTestTrpcClient, createTrpcFaults, type TrpcFaults } from './testTrpcClient';

export interface IntegrationHarness {
  root: ReturnType<typeof createAppRoot>;
  /** The same client the tree uses — for arranging state the way the server sees it. */
  trpc: ReturnType<typeof createTestTrpcClient>;
  sidecar: Sidecar;
  fakes: FakeDeps;
  /**
   * Make a procedure reject, for the error branches with no cheap real condition. Prefer
   * creating the real condition where one exists (`BRANCHES.md` → E vs F).
   */
  faults: TrpcFaults;
  /** Disposes the root (and the sidecar, if this harness owns it). */
  dispose(): Promise<void>;
  /**
   * A detached window's root for `tabId`, over a client of its own to the same sidecar, as a second
   * webview has. The caller disposes it.
   */
  openDetachedRoot(tabId: string): {
    root: ReturnType<typeof createDetachedRoot>;
    trpc: ReturnType<typeof createTestTrpcClient>;
    fakes: FakeDeps;
    dispose(): void;
  };
}

export interface HarnessOptions {
  /**
   * Boot a sidecar of this harness's own instead of using the file's shared one.
   * For tests that need a DB no other test has written to.
   */
  isolate?: boolean;
  /**
   * Per-test deps, spread over the fakes and after `trpc`. This is how a branch behind a
   * capability the suite does not fake by default is reached. Keep this to capabilities:
   * `ctx.deps` is the ONLY mock boundary, and a test that overrides `trpc` wholesale has left
   * this layer for the unit layer.
   */
  deps?: Partial<AppDeps>;
  /**
   * Environment for this harness's sidecar (implies `isolate`, since the file's shared one is
   * already running with whatever it started with). The approval broker's hold/TTL knobs are
   * what this exists for — see `SidecarOptions.env`.
   */
  env?: Record<string, string>;
  /**
   * Leave the password question open. A suite sidecar has no credential store, so by default the
   * harness chooses "store with reduced protection", which is what every earlier build did. A
   * case about the question itself passes this (implies `isolate`).
   */
  askWherePasswordsGo?: boolean;
}

/**
 * A suite sidecar's choice for passwords: stored, as before the question existed. The sidecar
 * runs with no key, so without a choice every typed password would stay for the session only.
 */
async function storePasswords(sidecar: Sidecar): Promise<Sidecar> {
  await createTestTrpcClient(sidecar.url, sidecar.token).system.setSecretsFallback.mutate({
    mode: 'stored',
    deleteStoredPasswords: false
  });
  return sidecar;
}

let shared: Sidecar | null = null;

/** Boot the file's shared sidecar. Call in `beforeAll`; pair with `stopSharedSidecar`. */
export async function startSharedSidecar(): Promise<Sidecar> {
  shared ??= await storePasswords(await startSidecar());
  return shared;
}

export async function stopSharedSidecar(): Promise<void> {
  const current = shared;
  shared = null;
  await current?.stop();
}

export async function createIntegrationHarness(
  options: HarnessOptions = {}
): Promise<IntegrationHarness> {
  const owned =
    options.isolate === true || options.env !== undefined || options.askWherePasswordsGo === true;
  const sidecar = !owned
    ? await startSharedSidecar()
    : options.askWherePasswordsGo === true
      ? await startSidecar({ env: options.env })
      : await storePasswords(await startSidecar({ env: options.env }));
  const faults = createTrpcFaults();
  const trpc = createTestTrpcClient(sidecar.url, sidecar.token, faults);
  const fakes = createFakeDeps();
  // The fake dialog answers its paths as before, and its grant methods get a real grant for each
  // path from the sidecar's host route, as the Tauri host does. A detached
  // root gets the same.
  const granted = async (
    picked: Promise<{ path: string } | null>,
    purpose: 'read' | 'write' | 'directory'
  ) => {
    const answer = await picked;
    return answer && { path: answer.path, grant: await sidecar.grant(answer.path, purpose) };
  };
  const withGrants = (target: ReturnType<typeof createFakeDeps>): void => {
    const dialog = target.deps.dialog as DialogService;
    target.deps.dialog = {
      ...dialog,
      openFileGrant: (fileType) => granted(dialog.openFileGrant(fileType), 'read'),
      openDirectoryGrant: () => granted(dialog.openDirectoryGrant(), 'directory'),
      saveFileGrant: (fileType, name) => granted(dialog.saveFileGrant(fileType, name), 'write')
    };
  };
  withGrants(fakes);
  const root = createAppRoot({ ...fakes.deps, trpc, ...options.deps });
  // The app's two mount points attach this in an effect; a headless root has to do it
  // itself. Without it the sidecar's pushes never reach the tree and half the branches
  // in the suite would be unreachable — see `data/serverPush/serverPush.controller.ts`.
  root.api.ensureServerPush();

  return {
    root,
    trpc,
    sidecar,
    fakes,
    faults,
    dispose: async () => {
      root.dispose();
      if (owned) await sidecar.stop();
    },
    openDetachedRoot: (tabId) => {
      const detachedTrpc = createTestTrpcClient(sidecar.url, sidecar.token, createTrpcFaults());
      const detachedFakes = createFakeDeps();
      withGrants(detachedFakes);
      const detached = createDetachedRoot({
        tabId,
        deps: { ...detachedFakes.deps, trpc: detachedTrpc }
      });
      detached.api.ensureServerPush();
      return {
        root: detached,
        trpc: detachedTrpc,
        fakes: detachedFakes,
        dispose: () => detached.dispose()
      };
    }
  };
}

/**
 * How long a `waitFor` gets by default: 10s everywhere.
 *
 * A longer CI budget does not help. CI's `waitFor` timeouts come from contention (every worker
 * boots its own Bun sidecar and they all talk to one Mongo container), so a file that does not
 * get going fails its FIRST wait at any budget, and 25s inside a 30s `testTimeout` leaves so
 * little room that a case with two waits dies by test timeout instead, which reports worse.
 * `vitest.integration.config.ts` handles the contention.
 */
const DEFAULT_WAIT_MS = 10_000;

/**
 * Poll until `predicate` holds. The tree is asynchronous by construction — an
 * olas query resolves on its own schedule — and this suite has no React
 * `waitFor`, so signal assertions need one of these. Deliberately not a fixed
 * sleep: a fixed sleep is either flaky or slow, and usually both.
 */
export async function waitFor(
  predicate: () => boolean,
  { timeoutMs = DEFAULT_WAIT_MS, intervalMs = 20, label = 'condition' } = {}
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor: ${label} did not hold within ${timeoutMs}ms`);
}

/**
 * The same wait for a predicate that has to ASK — a row read back over the wire, a file on
 * disk, anything asynchronous.
 *
 * It is a separate function on purpose: `waitFor` takes a **synchronous** predicate, and an
 * `async` one handed to it returns a Promise, which is always truthy — so the wait passes on
 * the first tick and the assertions after it run against the pre-write state. That mistake has
 * its own entry in `BRANCHES.md` (trap 30), which is why this exists rather than being
 * hand-rolled per file.
 */
export async function waitForServer(
  predicate: () => Promise<boolean>,
  { timeoutMs = DEFAULT_WAIT_MS, intervalMs = 50, label = 'condition' } = {}
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitForServer: ${label} did not hold within ${timeoutMs}ms`);
}
