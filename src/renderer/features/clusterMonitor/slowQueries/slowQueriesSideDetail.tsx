import type { MonitorOperationsSpec } from '@renderer/features/clusterMonitor/monitorModel';
import type {
  HistoryEntry,
  Operation
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { MdClose } from 'react-icons/md';
import { CommandDetail } from './slowQueriesDetail';

/**
 * The chosen operation's detail beside the table at a wide panel, where opening a row in place
 * would push rows down with empty space to the right. It shows the same `CommandDetail` as the
 * inline row. With no row chosen it says how to choose one; an operation that left the Live list
 * says so.
 */
export function OperationSideDetail({
  op,
  chosen,
  operations,
  onClose
}: {
  /** The chosen row, or `null` when it is not in the list. */
  op: Operation | HistoryEntry | null;
  /** Whether a row is chosen at all. */
  chosen: boolean;
  operations: MonitorOperationsSpec;
  onClose: () => void;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: Escape inside the panel closes it, as Escape closes a row's inline detail; the Close button is the pointer and Tab route.
    <aside
      id="operation-side-detail"
      aria-label="Operation detail"
      className="w-[380px] shrink-0 border-l border-border overflow-auto bg-background-secondary"
      data-testid="operation-side-detail"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && op) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {!op ? (
        <p className="p-4 text-xs text-foreground-tertiary">
          {chosen
            ? 'This operation is not in the list now: it finished, or a filter or search hides it.'
            : 'Choose an operation to see its command and details here.'}
        </p>
      ) : (
        <div className="flex flex-col">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border min-w-0">
            <span className="font-mono text-xs px-1.5 py-0.5 rounded border border-border-control shrink-0">
              {op.type}
            </span>
            <span className="font-mono text-xs truncate min-w-0" title={op.namespace}>
              {op.namespace}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="ml-auto p-1 rounded cursor-pointer text-foreground-tertiary hover:text-foreground hover:bg-hover transition-colors"
              aria-label="Close the operation detail"
              title="Close"
            >
              <MdClose size={14} />
            </button>
          </div>
          <CommandDetail
            commandShape={op.commandShape}
            rawCommand={op.rawCommand}
            description={op.description}
            op={op}
            tall
            {...(operations.detail ? { detail: operations.detail } : {})}
          />
        </div>
      )}
    </aside>
  );
}
