/**
 * The preview drawer of a SQL grid's focused row: MongoDB's drawer
 * (`previewDrawer.tsx`) at the right of the grid, opened and closed with Ctrl or Cmd+I.
 * It lists each column of the result in its order with its name, its type and its exact value:
 * NULL as the keyword, empty text as such, and a cut value as its start with the `cut` mark and
 * the cell's own title. The value inspector stays for one cell (F2, Enter, a double-click).
 */
import { useValue } from '@kontsedal/olas-react';
import { cellText, headerLabels } from '@renderer/features/sqlQuery/grid/providerGrid';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { PreviewDrawer } from '@renderer/results/grid/previewDrawer';
import {
  isBytesCell,
  isCutCell,
  type SqlCell,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import type React from 'react';
import { MdClose } from 'react-icons/md';
import { sqlCellTitle } from '../grid/providerCell';

/** The head's label with no focused row: how to focus one, as MongoDB's drawer says it. */
const NO_ROW_TITLE = 'Focus a row to preview';

export function ProviderRowPreview({
  grid,
  result,
  containerRef
}: {
  grid: ProviderGrid;
  result: SqlResult;
  containerRef: React.RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const { layout } = grid;
  const open = useValue(layout.previewOpen);
  const width = useValue(layout.previewWidth);
  const focused = useValue(layout.focusedRow);
  if (!open) return null;
  const payload = tabularOf(result);
  const row = focused ? payload?.rows[focused.rowIndex] : undefined;
  const columns = payload ? [...payload.columns].sort((a, b) => a.ordinal - b.ordinal) : [];
  const labels = new Map(headerLabels(columns).map((label) => [label.id, label]));
  return (
    <PreviewDrawer
      width={width}
      onWidthChange={layout.setPreviewWidth}
      containerRef={containerRef}
      resizeLabel="Resize row preview"
      title={row && focused ? `Row ${focused.rowNumber}` : NO_ROW_TITLE}
      data-testid="row-preview"
      actions={
        <button
          type="button"
          onClick={layout.togglePreview}
          title="Close (Cmd/Ctrl+I)"
          aria-label="Close the row preview"
          className="rounded p-0.5 transition-colors hover:bg-(--color-button-hoverBackground)"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          <MdClose size={14} />
        </button>
      }
    >
      {row ? (
        <dl className="m-0 h-full overflow-y-auto px-2 py-1.5 flex flex-col gap-2 text-xs">
          {columns.map((column) => {
            const label = labels.get(column.id);
            const name = `${column.name}${label?.ordinal != null ? ` #${label.ordinal}` : ''}`;
            return (
              <div
                key={column.id}
                className="flex flex-col gap-0.5 min-w-0"
                data-testid={`row-preview ${name}`}
              >
                <dt className="flex items-baseline gap-1.5 min-w-0">
                  <span className="font-mono font-medium truncate" title={name}>
                    {name}
                  </span>
                  <span
                    className="font-mono text-10 text-foreground-tertiary truncate"
                    title={column.typeName}
                  >
                    {column.typeName}
                  </span>
                </dt>
                <dd className="m-0 min-w-0">
                  <PreviewValue cell={row[column.ordinal] ?? null} />
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <div
          className="flex items-center justify-center h-full text-12 px-3 text-center"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Focus a row with the arrow keys or click to preview it here.
        </div>
      )}
    </PreviewDrawer>
  );
}

/** A value as the drawer shows it: the exact text, the NULL keyword, empty text, a cut start. */
function PreviewValue({ cell }: { cell: SqlCell }): React.JSX.Element {
  if (cell === null) {
    return (
      <span className="font-mono italic text-foreground-secondary">
        {/* A screen reader tells it from the text `NULL`, as in the grid. */}
        <span className="sr-only">SQL </span>NULL
      </span>
    );
  }
  const text = cellText(cell) ?? '';
  if (text === '') return <span className="italic text-foreground-tertiary">empty text</span>;
  return (
    <span
      className="font-mono whitespace-pre-wrap break-all"
      title={isCutCell(cell) || isBytesCell(cell) ? sqlCellTitle(cell) : undefined}
    >
      {text}
      {isCutCell(cell) && (
        <span className="ml-1.5 rounded px-1 text-10 font-sans text-foreground-secondary bg-background-tertiary">
          cut
        </span>
      )}
    </span>
  );
}
