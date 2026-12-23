/**
 * The open-modal stack's top entry, as a signal the controller tree can read. `ModalProvider` owns
 * the stack as React state; the tree owns the modal controllers, and a collection needs a reactive
 * source, so the provider publishes its top here and both roots source a 0-or-1 collection from it.
 *
 * Only the top: `ModalProvider` renders only `modals[modals.length - 1]`, so a covered modal's
 * controller is disposed and rebuilt on uncover, like its component. An eager-JSX `openModal({ id,
 * content })` carries no props and publishes `null`; only Storybook still uses it.
 */
import { signal } from '@kontsedal/olas-core';

export interface TopModal {
  /** The registry id the modal was opened with — the collection's key. */
  id: string;
  /** The props it was opened with. Passed to the controller with `modalId` added. */
  props: Record<string, unknown>;
}

/** `null` whenever nothing is open, or the top entry is a legacy eager-JSX one. */
const topModal = signal<TopModal | null>(null);

export function readTopModal() {
  return topModal;
}

/**
 * Called by `ModalProvider` whenever the top of its stack changes. Publishing an equal
 * entry is not deduped here — the provider only calls this when the top's id or props
 * object actually moves, and the collection's own diff makes a same-key republish a no-op.
 */
export function publishTopModal(next: TopModal | null): void {
  topModal.set(next);
}

/** Test-only: forget whatever a previous case left open. */
export function __resetModalStackForTest(): void {
  topModal.set(null);
}
