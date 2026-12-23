/**
 * The multi-document selection's state (the selected document indices and the Shift anchor), owned
 * by the result view's controller. In a `useState` it would belong to the mounted component, and
 * moving a tab to another panel remounts its content; the controller member survives the move
 * (`tabCollection.ts`). `writes.client.integration.test.ts` pins it.
 *
 * The result viewer's controller owns one selection for the table and the tree, so a view switch
 * keeps it. A new run, a Load more or a failed run clears it, so a bulk action never hits other
 * documents at old positions; a delete keeps the survivors at their new positions (`retain`). The
 * gestures stay in React (`useDocumentSelection`). A plain factory, not a `ctx` composable: there
 * is nothing to dispose.
 */
import { computed, type ReadSignal, signal } from '@kontsedal/olas-core';

/** Empty, and shared — a fresh `Set` per read would break every identity dedupe downstream. */
const NO_SELECTION: ReadonlySet<number> = new Set<number>();

export interface DocumentSelectionState {
  /** Selected DOCUMENT indices — positions in the full result array, not on the page. */
  selected: ReadSignal<ReadonlySet<number>>;
  /** How many are selected. A number, so it dedupes where the `Set` would not. */
  count: ReadSignal<number>;
  /** Visual-order index of the last row selected — the Shift range's origin. */
  anchor: ReadSignal<number | null>;
  clear(): void;
  add(documentIndex: number): void;
  toggle(documentIndex: number): void;
  /** Additive, for a Shift range: every index in `documentIndices` joins the selection. */
  addRange(documentIndices: readonly number[]): void;
  /** Replaces the selection outright, for select-all-on-page. */
  replace(documentIndices: readonly number[]): void;
  setAnchor(orderIndex: number | null): void;
  /**
   * After a delete: `remaining` are the old indices of the documents that stay, in order. A
   * selected one moves to its new index, and a deleted one leaves the selection.
   */
  retain(remaining: readonly number[]): void;
}

/**
 * The same state as the VIEW receives it — signals unwrapped to plain values by the bridge, the
 * mutators passed through as they are (they are stable for the member's whole life, so they cost
 * a bridge memo nothing). One member on the view contract rather than eight.
 */
export interface DocumentSelectionHandle
  extends Omit<DocumentSelectionState, 'selected' | 'count' | 'anchor' | 'retain'> {
  selected: ReadonlySet<number>;
  count: number;
  anchor: number | null;
}

export function createDocumentSelection(): DocumentSelectionState {
  const selected = signal<ReadonlySet<number>>(NO_SELECTION);
  const anchor = signal<number | null>(null);

  /** Every mutation goes through a new `Set`, so a reader that dedupes on identity sees it. */
  const mutate = (fn: (next: Set<number>) => void): void => {
    const next = new Set(selected.peek());
    fn(next);
    selected.set(next);
  };

  return {
    selected,
    count: computed(() => selected.value.size),
    anchor,
    clear() {
      // The empty case returns the SHARED empty set rather than a new one: clearing twice must
      // not look like a change to anything watching identity.
      if (selected.peek().size > 0) selected.set(NO_SELECTION);
      anchor.set(null);
    },
    add(documentIndex) {
      mutate((next) => next.add(documentIndex));
    },
    toggle(documentIndex) {
      mutate((next) => {
        if (next.has(documentIndex)) next.delete(documentIndex);
        else next.add(documentIndex);
      });
    },
    addRange(documentIndices) {
      mutate((next) => {
        for (const index of documentIndices) next.add(index);
      });
    },
    replace(documentIndices) {
      selected.set(documentIndices.length === 0 ? NO_SELECTION : new Set(documentIndices));
    },
    setAnchor(orderIndex) {
      anchor.set(orderIndex);
    },
    retain(remaining) {
      const current = selected.peek();
      if (current.size === 0) return;
      const next: number[] = [];
      remaining.forEach((oldIndex, newIndex) => {
        if (current.has(oldIndex)) next.push(newIndex);
      });
      selected.set(next.length === 0 ? NO_SELECTION : new Set(next));
      // The anchor is a position in the view's order, which the delete moved: a new range starts
      // from the next click.
      anchor.set(null);
    }
  };
}
