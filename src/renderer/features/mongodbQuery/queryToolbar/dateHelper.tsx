/**
 * The date-helper's mount point. Kept as `dateHelper.tsx` (not `index.tsx`) because
 * `queryToolbar.view.tsx` imports it by that path; the `hideLabel` prop signature is
 * unchanged, so nothing upstream moves.
 *
 * The `Bound` split keeps the bridge's hooks out of the null guard.
 */

import type { DateHelperApi } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import { useDateHelperBridge } from './dateHelper.bridge';
import { DateHelperView } from './dateHelper.view';

/**
 * ATTACH, not construct: `queryToolbarController` owns this as a 0-or-1 `attachWhen` child whose
 * predicate is the toolbar view's own JSX gate (`toolbarVisible.dateHelper && !hideDateHelper`), so
 * a toolbar narrowing past 550px disposes it and a widening rebuilds it. The api arrives as a prop
 * from the toolbar's view.
 */
export const DateHelper = ({ api }: { api: DateHelperApi | null }) => {
  // `null` while the predicate is false.
  if (api === null) return null;
  return <DateHelperBound api={api} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function DateHelperBound({ api }: { api: DateHelperApi }) {
  const controller = useDateHelperBridge(api);
  return <DateHelperView controller={controller} />;
}
