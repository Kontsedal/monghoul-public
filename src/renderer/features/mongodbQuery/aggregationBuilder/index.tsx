/**
 * The aggregation builder's mount point. `tabId` is the only construction prop (stable for the
 * mount's life); everything else is pushed in by `useAggregationBuilderBridge`, so
 * `queryTab.view.tsx`'s props are this bridge's inputs.
 *
 * `api` is `null` while the tab is not in builder mode; the `Bound` split keeps the bridge's hooks
 * out of that conditional.
 */
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { AggregationBuilderApi } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller';
import { useAggregationBuilderBridge } from './aggregationBuilder.bridge';
import { AggregationBuilderView } from './aggregationBuilder.view';

interface AggregationBuilderProps {
  tabId: string;
  code: string;
  connectionId: string;
  dbName: string;
  dbSchemas: DbSchema[];
  defaultCollection?: string;
  onChange: (code: string) => void;
  initialBuilderStages?: import('@shared/types').BuilderStage[];
  initialBuilderCollectionName?: string;
  relationshipHints?: readonly import('@shared/databaseMap/databaseMap').RelationshipHint[];
}

/**
 * ATTACH, not construct: `queryTabController` owns this as a 0-or-1 `attachWhen` child whose
 * predicate is the tab view's own `editorMode === 'builder'` gate, so switching to the code editor
 * disposes it and switching back rebuilds it. The api arrives as a prop from the tab's view.
 */
export const AggregationBuilder = ({
  api,
  ...props
}: { api: AggregationBuilderApi | null } & AggregationBuilderProps) => {
  // `null` while the predicate is false.
  if (api === null) return null;
  return <AggregationBuilderBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function AggregationBuilderBound({
  api,
  ...props
}: { api: AggregationBuilderApi } & AggregationBuilderProps) {
  const controller = useAggregationBuilderBridge(api, props);
  return <AggregationBuilderView controller={controller} />;
}
