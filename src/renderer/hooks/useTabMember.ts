/**
 * Attach a React view to a collection-owned tab controller by identity. Tab views attach to a
 * member the root's `ctx.collection(tabs)` owns; olas-react has no helper for that, so this
 * composes `useRoot<AppApi>()` with `use(app.tabs.items, { select })`, projected to the member
 * whose `key === tabId`.
 *
 * It is reactive to membership (`app.tabs.get(tabId)` is not): a view mounted before its member
 * exists reads `null` until it appears, and a disposed member flips it back. A living member's
 * `api` is stable, so nothing re-renders needlessly.
 */
import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi, TabMemberApi } from '@renderer/app.controller';

/**
 * The `Api` type parameter narrows the union to the branch the caller knows it will get:
 * `TabContent` dispatches by `tab.type` and each tab `index.tsx` attaches only for its own
 * type, so `useTabMember<QueryTabApi>(tabId)` inside the query view is sound — the collection
 * factory keyed the member on the SAME `tabMeta[id].type`. The cast lives here so call sites
 * stay a clean `useTabMember<XxxApi>(tabId)`; it defaults to the full union for the untyped
 * proof/lookup case.
 */
export function useTabMember<Api extends TabMemberApi = TabMemberApi>(tabId: string): Api | null {
  const app = useRoot<AppApi>();
  return useValue(app.tabs.items, {
    select: (items) => (items.find((m) => m.key === tabId)?.api ?? null) as Api | null
  });
}
