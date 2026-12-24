/**
 * The open modal's controller, owned by the tree. `ModalProvider` publishes its stack's top entry
 * (`workspace/modals/modalStack.ts`), both roots source a 0-or-1 collection from it, and each modal's mount
 * point attaches to `modalApi`, so a view never owns a modal's lifetime.
 *
 * `workspace/modals/controllerRegistry.ts` is a synchronous map: modal controllers are not code-split,
 * which avoids an "api undefined while a chunk loads" hazard. A modal with no controller is dropped
 * from the source. Only the top of the stack is mounted, and keying on the modal id matches that:
 * closing or covering disposes, uncovering builds a fresh one. The host passes `modalId` from the
 * stack entry, so a modal can close itself.
 */
import { type Ctx, computed } from '@kontsedal/olas-core';
import { modalController } from '@renderer/workspace/modals/controllerRegistry';
import { readTopModal, type TopModal } from './modalStack';

/** Stable identities so the collection's diff is a no-op while the top does not move. */
const NO_MODAL: readonly TopModal[] = [];

/**
 * The modal children a root owns. Shared by `appController` and `detachedController`, because the
 * provider stack — and so `ModalProvider` — wraps either window.
 */
export function modalChild(ctx: Ctx) {
  const top = readTopModal();

  const modals = ctx.collection({
    /**
     * The published top, or nothing — and nothing also for a modal with no controller
     * (`ConfirmModal`, a legacy eager-JSX entry). Filtering in the SOURCE is what lets the
     * factory below assume a controller exists: an unfiltered source would need a member that
     * exposes `null`.
     */
    source: computed<readonly TopModal[]>(() => {
      const t = top.value;
      return t && modalController(t.id) ? [t] : NO_MODAL;
    }),
    keyOf: (m: TopModal) => m.id,
    factory: (m: TopModal) => ({
      // Non-null by the source's filter. `modalId` is supplied here because every
      // modal takes it in props to close itself, and the stack entry is where it comes from.
      controller: modalController(m.id)!,
      props: { ...m.props, modalId: m.id }
    })
  });

  return {
    /**
     * WHICH modal the api below belongs to, or `null` when there is no member.
     *
     * Published beside the api rather than inferred from it, because the two can disagree for a
     * render and the mount point is the only place that knows which modal it IS. `ModalProvider`
     * publishes its stack top from a LAYOUT effect, so on the turn a second modal is pushed React
     * has already rendered the new component while this collection still holds the covered
     * modal's controller — `useModalApi` compares this against the id it is rendering for and
     * answers `null` on a mismatch. Without it, modal B's bridge is handed modal A's controller
     * and every field it reads is `undefined`.
     */
    openId: computed<string | null>(() => modals.items.value[0]?.key ?? null),
    /**
     * The open modal's controller, or `null` — while nothing is open, and for a modal that has no
     * controller. Mount points reach it through `useModalApi`, which pairs it with `openId`; a
     * bare read is only sound for a caller that already knows which modal is on screen.
     *
     * `?? null` rather than the bare lookup: a modal renders once before `ModalProvider`'s layout
     * effect publishes it, so the collection has no member yet, and every mount point guards on
     * `api === null`. Returning `undefined` there walks straight past those guards. (The
     * collection itself builds the member in the same turn as the publish.)
     */
    api: computed<unknown>(() => modals.items.value[0]?.api ?? null),
    /** The collection itself, for tests that assert on membership. */
    members: modals
  };
}

export type ModalChild = ReturnType<typeof modalChild>;
