/**
 * Registry id to the modal's olas controller: what the tree asks, filled by the app. The catalog
 * (`controllerCatalog.ts`) is installed by the app's entry rather than imported here, so a test
 * root does not load every modal controller. The boot windows are installed first
 * (`installModalControllers`), and each other window's controller is added when it first opens
 * (`addModalController`), because `workspace/modals/registry.tsx` loads view and controller together
 * before `ModalProvider` stacks the window; so the map stays synchronous. A modal with no entry has
 * no controller (`ConfirmModal` is React-owned).
 */
import type { ControllerDef } from '@kontsedal/olas-core';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';

/**
 * `unknown` on both parameters: the map is heterogeneous, and the props it is called with come
 * from `ModalPropsMap` at the *call site* rather than from here. Every controller additionally
 * receives `modalId`, which is why even a props-less controller is constructed with an object
 * (harmless — it ignores what it does not read).
 */
export type ModalControllerMap = Partial<
  Record<keyof ModalPropsMap, ControllerDef<unknown, unknown>>
>;

let controllers: ModalControllerMap = {};

/**
 * Install the catalog. Called once by the app's entry (`workspace/modals/install.tsx`) with
 * `MODAL_CONTROLLERS`, and by the tests that exercise the real chain. Until it is called, every id answers
 * `undefined` — which `modalChild` reads as "this modal has no controller", so a modal would open
 * with a `null` api rather than crash. Do not drop the call.
 */
export function installModalControllers(map: ModalControllerMap): void {
  controllers = map;
}

/** Add the controller of a window that loaded on its first open (`workspace/modals/registry.tsx`). */
export function addModalController(
  id: keyof ModalPropsMap,
  controller: ControllerDef<unknown, unknown>
): void {
  controllers = { ...controllers, [id]: controller };
}

/** Test-only: back to an empty catalog. */
export function __resetModalControllersForTest(): void {
  controllers = {};
}

/** The controller for `id`, or `undefined` for a modal that has none. */
export function modalController(id: string): ControllerDef<unknown, unknown> | undefined {
  return controllers[id as keyof ModalPropsMap];
}
