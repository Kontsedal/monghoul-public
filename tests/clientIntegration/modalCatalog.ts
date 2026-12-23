/**
 * Opening a modal headlessly — the fourth drive mechanism (`BRANCHES.md`).
 *
 * A modal's controller is owned by the tree, not by its component: `ModalProvider`
 * publishes its stack top into `workspace/modals/modalStack.ts` and both roots source a 0-or-1
 * collection off it (`workspace/modals/modalChild.ts`). So a headless root CAN hold a real modal
 * controller — 27 of them, ~700 decision branches — but only once two gates are open:
 *
 *  1. **the catalog is installed.** `workspace/modals/controllerRegistry.ts` is an accessor
 *     the app's entry fills (`trpc.tsx` calls `installModalControllers`). Until then every
 *     id answers `undefined` and `modalChild`'s source filters the modal out entirely.
 *  2. **something publishes the top.** In the app that is the provider's layout effect;
 *     here it is `fakeDeps`'s `modals` service, which models the stack for exactly this
 *     reason. `openModal()` below goes through `deps.modals.openRegistry`, so the path a
 *     test drives is the path a controller command drives.
 *
 * **Why this is its own module and not part of `harness.ts`.** Importing the catalog pulls
 * all 27 modal controllers onto the importer's module graph. That is ~750ms here and was
 * measured at +45s across 47 files on the unit suite, which is why the app installs the
 * catalog instead of the registry importing it (see the note in `controllerRegistry.ts`).
 * Only a file that drives modals should pay it, so it imports this.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { connectionModalShellController } from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import {
  MODAL_CONTROLLER_LOADERS,
  MODAL_CONTROLLERS
} from '@renderer/workspace/modals/controllerCatalog';
import {
  __resetModalControllersForTest,
  installModalControllers
} from '@renderer/workspace/modals/controllerRegistry';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import type { IntegrationHarness } from './harness';
import { waitFor } from './harness';

/**
 * Call once per test file, in `beforeAll`, and await it. Pair with `resetModalCatalog()` in
 * `afterAll`. Most controllers load on their window's first open in the app, so this loads them all
 * at once: a headless root opens a modal through `deps.modals`, which has no load step.
 */
export async function installModalCatalog(): Promise<void> {
  const loaded = await Promise.all(
    Object.entries(MODAL_CONTROLLER_LOADERS).map(async ([id, load]) => [id, await load()] as const)
  );
  installModalControllers({ ...MODAL_CONTROLLERS, ...Object.fromEntries(loaded) });
}

/** Back to an empty catalog, so a later file in the same process starts where it expected to. */
export function resetModalCatalog(): void {
  __resetModalControllersForTest();
}

/**
 * Open a registry modal the way a controller command does, and hand back the controller
 * the tree built for it.
 *
 * The collection builds the member in the same turn as the publish, so when the member exists
 * the wait returns at once. It stays as a named check: a modal that fails to build shows up as
 * a labelled timeout rather than as a `null` api.
 *
 * The api is typed by the caller, because the registry is heterogeneous by construction —
 * `modalController` is a `Partial<Record<keyof ModalPropsMap, ControllerDef<any, any>>>`
 * and the props type is pinned at the call site, which is what this signature does.
 */
export async function openModal<TApi, K extends keyof ModalPropsMap = keyof ModalPropsMap>(
  harness: IntegrationHarness,
  id: K,
  props: ModalPropsMap[K]
): Promise<TApi> {
  harness.fakes.deps.modals?.openRegistry(id, props);
  const member = harness.root.api.modal.api;
  await waitFor(() => member.peek() !== null, {
    label: `modal "${String(id)}" controller to be constructed`
  });
  return member.peek() as TApi;
}

/** The shell's api, as `openModal` hands it back for the two connection ids. */
type ConnectionShellApi = CtrlApi<typeof connectionModalShellController>;

/**
 * Open the connection modal and hand back its MongoDB form. The two connection ids open a shell
 * that holds the engine form, so a case that drives the MongoDB form waits for the shell's
 * `mongoForm` member.
 */
export async function openConnectionForm<TApi, K extends 'add-connection' | 'edit-connection'>(
  harness: IntegrationHarness,
  id: K,
  props: ModalPropsMap[K]
): Promise<TApi> {
  const shell = await openModal<ConnectionShellApi, K>(harness, id, props);
  await waitFor(() => shell.mongoForm.peek() !== null, { label: 'the MongoDB form' });
  return shell.mongoForm.peek() as TApi;
}
