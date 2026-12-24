/** The result's views as tabs: the full-density header's view switcher. */
import { VIEW_LABELS, type ViewType, ViewType as VT } from '@renderer/results/values/resultTypes';
import { cn } from '@renderer/utils/cn';

const VIEW_TEST_IDS: Record<string, string> = {
  [VT.TREE]: 'result-view-tree',
  [VT.TABLE]: 'result-view-table',
  [VT.RAW]: 'result-view-raw',
  [VT.CHART]: 'result-view-chart',
  [VT.ADVANCED_EXPLAIN]: 'result-view-explain',
  [VT.VISUAL]: 'result-view-visual'
};

export function ViewTabs({
  views,
  currentView,
  onViewChange,
  onOpenViewMenu
}: {
  views: ViewType[];
  currentView: ViewType;
  onViewChange: (view: ViewType) => void;
  /** Opens a tab's menu of the default view. Absent where none can be set: a SQL read has none. */
  onOpenViewMenu?: (event: React.MouseEvent, view: ViewType) => void;
}) {
  return (
    <div className="inline-flex items-center gap-0.5">
      {views.map((view) => {
        const isActive = currentView === view;
        const hasContextMenu =
          onOpenViewMenu !== undefined && (view === VT.TABLE || view === VT.TREE);
        return (
          <button
            type="button"
            key={view}
            data-testid={VIEW_TEST_IDS[view]}
            onClick={() => onViewChange(view)}
            onContextMenu={hasContextMenu ? (e) => onOpenViewMenu(e, view) : undefined}
            className={cn(
              'font-medium rounded transition-colors px-1.5 py-0.5 text-11 border-none',
              // The ACTIVE tab keeps its primary tint on hover.
              isActive
                ? 'text-primary bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]'
                : 'text-foreground-tertiary bg-transparent hover:text-foreground-secondary hover:bg-hover'
            )}
            style={{ cursor: 'pointer' }}
          >
            {VIEW_LABELS[view]}
          </button>
        );
      })}
    </div>
  );
}
