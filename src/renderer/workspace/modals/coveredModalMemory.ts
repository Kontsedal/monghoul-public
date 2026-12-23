/**
 * What a covered modal keeps until it is uncovered. Covering a modal disposes its controller
 * (`workspace/modals/modalStack.ts`), so without this a hop would reset the covered modal's filters and
 * selection. A modal saves its place here on dispose and reads it when built again.
 *
 * The key is the stack entry's props object: `ModalProvider` stores it once in `openModal` and
 * publishes the same object each time the entry reaches the top, so the key survives cover and
 * uncover, a fresh open never reads an old place, and the `WeakMap` drops it with the entry.
 *
 * A modal that closes to go back to the one underneath can hand it a selection, keyed by modal id;
 * the two log windows link to each other this way rather than stacking a second copy.
 */
import { readTopModal } from './modalStack';

const memory = new WeakMap<object, unknown>();

/**
 * The key for the modal being built right now, or `null` outside the stack (a unit test, a story
 * that constructs the controller directly). Call it during construction, not later: after that
 * the top may be another modal.
 */
export function coveredModalKey(modalId: string): object | null {
  const top = readTopModal().peek();
  return top !== null && top.id === modalId ? top.props : null;
}

export function recallCoveredState<T>(key: object | null): T | undefined {
  return key === null ? undefined : (memory.get(key) as T | undefined);
}

export function rememberCoveredState(key: object | null, state: unknown): void {
  if (key !== null) memory.set(key, state);
}

const handBacks = new Map<string, string>();

/** Leave `rowId` for `modalId` to select when it is next built. Call before closing yourself. */
export function handBackSelection(modalId: string, rowId: string): void {
  handBacks.set(modalId, rowId);
}

/**
 * The selection handed back to `modalId`, once. A second construction (React's StrictMode builds
 * twice) finds nothing here, and reads the same row from the state the first one remembered.
 */
export function takeHandBack(modalId: string): string | undefined {
  const rowId = handBacks.get(modalId);
  handBacks.delete(modalId);
  return rowId;
}

/** Test-only: forget every hand-back a previous case left. */
export function __resetHandBacksForTest(): void {
  handBacks.clear();
}
