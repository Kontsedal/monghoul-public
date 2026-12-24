/**
 * A minimal tab-record controller for the leaf views that are still React hooks (`MarkdownViewer`,
 * the JSON viewer): a React hook cannot subscribe an olas query, so this subscribes `tabGetQuery`
 * and the hook reads the record through `useTabMember`. The full controllers embed the same read.
 * The once-shown latch lives here: `enabled` gates on `hasBeenActive`, seeded from the first-render
 * `isActive`, latched by `setActive(true)` and never un-set, because a detached subscription would
 * blank the panel. Parking is `suspendItem`'s job, and suspend keeps the latch.
 */
import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { createUnsavedToast } from '@renderer/workspace/providers/unsavedToast';

export interface TabRecordControllerProps {
  tabId: string;
  /**
   * `isActive` as of the first render. `useSession` captures construction props, so only the
   * first render's value seeds the latch; later activations arrive through `setActive`.
   */
  /**
   * Required, not optional-with-a-default. Both roots always pass a boolean, so a `?? false` here
   * would be unreachable — and a third root that forgot it would silently get a tab that had
   * never been shown.
   */
  initialActive: boolean;
}

export const tabRecordController = defineController((ctx, props: TabRecordControllerProps) => {
  const { tabId } = props;

  const hasBeenActive = signal(props.initialActive);

  const sub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [tabId],
    enabled: () => !!tabId && hasBeenActive.value
  });

  // A failed markdown save says why, once per episode; the text stays with the lane, the tab
  // strip marks the tab, and the next save or flush tries it again. It is armed at the
  // first save, so a tab that saves nothing (a JSON tab, a note only read) attaches no command
  // owner, and a note that mounts again does not repeat an old failure.
  const unsavedToast = createUnsavedToast(ctx, {
    tabId,
    text: 'Could not save the note',
    lanes: () => ctx.deps.commands.saveLanes()
  });

  return {
    /** `ReadSignal<Tab | undefined>` — the leaf narrows on `data?.type`. */
    tab: sub.data,
    isLoading: sub.isLoading,
    isError: computed(() => sub.error.value !== undefined),
    /**
     * Save a markdown tab's text through the window's save lane. The lane lives
     * on the root, so a view that unmounts (a panel move, a close) drops nothing it was given.
     */
    saveContent(content: string): void {
      unsavedToast.arm();
      ctx.deps.commands.saveLanes().submitContent(tabId, content);
    },
    /**
     * The last text this window submitted for the tab, saved or not. The record lags it (a content
     * save invalidates nothing), so a view that mounts again starts from this, not the record.
     */
    latestContent(): string | undefined {
      return ctx.deps.commands.saveLanes().latestContent(tabId);
    },
    /**
     * Wait for the tab's lanes; rejects when a save failed. A favorite takes the STORED content,
     * so its save waits for this first.
     */
    flushContent(): Promise<void> {
      return ctx.deps.commands.saveLanes().flush(tabId);
    },
    /** Latch the once-shown gate. Pushed by the leaf when its `isActive` turns true. */
    setActive(active: boolean): void {
      if (active) hasBeenActive.set(true);
    }
  };
});

export type TabRecordApi = CtrlApi<typeof tabRecordController>;
