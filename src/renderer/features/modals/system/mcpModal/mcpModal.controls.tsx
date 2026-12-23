import type { MCPScopeRow } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { cn } from '@renderer/utils/cn';
import { MdCheck, MdContentCopy, MdExpandLess, MdExpandMore } from 'react-icons/md';

/**
 * The modal's small presentational pieces — a labelled setting row, a copy button that
 * acknowledges the copy, and the scope picker.
 *
 * Shared by the sections rather than owned by one.
 */

/**
 * A settings row: what it governs on the left, the control on the right.
 *
 * The same anatomy as the `Switch` rows above it (label, description under it, control on the far
 * side), so a dropdown row and a toggle row read as one list rather than as two designs. Not a
 * `FormField`, which stacks its control UNDER the label — that shape is for a form being filled
 * in, and this is a standing setting being adjusted.
 */
export const SettingRow = ({
  label,
  description,
  control
}: {
  /** A node, not a string: the tool-group rows hang a count off their title. */
  label: React.ReactNode;
  /** Empty omits the line entirely — a collapsed tool group is one row, not one row plus 2px. */
  description: string;
  control: React.ReactNode;
}) => (
  /*
   * STACKS below `sm`, rather than wrapping.
   *
   * The control beside this text is `shrink-0` and some of them are 230px wide, so in a narrow
   * modal the label column would be squeezed to about 50px, narrower than the word `Changing`.
   * `flex-wrap` alone keeps both on one line whenever it can, so the description becomes a
   * six-word-tall ribbon next to the control. Stacking gives the label and its description the
   * full width and puts the control under them.
   */
  <div className="flex flex-col sm:flex-row sm:items-center gap-y-1.5 sm:gap-x-3">
    <div className="flex-1 min-w-0">
      <span className="text-sm font-medium block leading-tight text-foreground">{label}</span>
      {description !== '' && (
        <span className="text-xs block mt-0.5 leading-snug text-foreground-tertiary">
          {description}
        </span>
      )}
    </div>
    <div className="sm:shrink-0">{control}</div>
  </div>
);

/**
 * Not a `Button variant="ghost"`. Ghost carries a fixed height and a text-sized gap; this is an
 * icon-only square that
 * to sit flush against a `<code>` block, and it swaps its FOREGROUND to the success colour while
 * keeping the ghost hover, which no variant expresses. It borrows ghost's exact hover classes so
 * it reads as one of them.
 */
export const CopyButton = ({ onClick, copied }: { onClick: () => void; copied: boolean }) => (
  <button
    type="button"
    onClick={onClick}
    className={cn(
      'shrink-0 p-1.5 rounded transition-colors bg-transparent hover:bg-hover',
      // A button showing "Copied!" keeps the success colour under the pointer.
      copied ? 'text-success' : 'text-foreground-tertiary hover:text-foreground-secondary'
    )}
    title={copied ? 'Copied!' : 'Copy'}
  >
    {copied ? <MdCheck size={14} /> : <MdContentCopy size={14} />}
  </button>
);

/**
 * The connection/database allowlist. Two levels, told apart by treatment rather
 * than by indentation alone: a connection is its colour dot plus its name, a
 * database is a monospace identifier under it. Out-of-scope names drop to the
 * tertiary foreground, so what MCP can reach is legible without reading a single
 * checkbox.
 */
export const ScopePicker = ({
  rows,
  onToggleConnection,
  onToggleDatabase,
  onToggleExpanded
}: {
  rows: MCPScopeRow[];
  onToggleConnection: (connectionId: string) => void;
  onToggleDatabase: (connectionId: string, dbName: string) => void;
  onToggleExpanded: (connectionId: string) => void;
}) => {
  if (rows.length === 0) {
    return (
      <div
        data-testid="mcp-scope-empty"
        className="border rounded-md px-3 py-3 text-xs"
        style={{
          borderColor: 'var(--color-border)',
          backgroundColor: 'var(--color-background-secondary)',
          color: 'var(--color-foreground-tertiary)'
        }}
      >
        No saved connections yet — add one and it will show up here to pick from.
      </div>
    );
  }

  const inScope = rows.filter((row) => row.state !== 'none').length;

  return (
    <>
      <div
        data-testid="mcp-scope-list"
        className="border rounded-md overflow-hidden"
        style={{
          borderColor: 'var(--color-border)',
          backgroundColor: 'var(--color-background-secondary)'
        }}
      >
        {/* Outer box clips the corners, inner box scrolls — as the activity log below. */}
        <div className="max-h-56 overflow-y-auto">
          {rows.map((row, i) => (
            <div
              key={row.connectionId}
              style={{ borderTop: i > 0 ? '1px solid var(--color-border)' : 'none' }}
            >
              <div className="flex items-center gap-2 px-3 py-1.5 transition-colors hover:bg-hover">
                {/* The name is rendered as a sibling button, so this checkbox has no visible
                    label of its own — and without `ariaLabel` a screen reader hears "checkbox,
                    not checked" for every connection in the allowlist. */}
                <Checkbox
                  size="sm"
                  ariaLabel={`${row.name} — reachable by assistants`}
                  data-testid={`mcp-scope-connection-${row.connectionId}`}
                  checked={row.state === 'all'}
                  indeterminate={row.state === 'partial'}
                  onChange={() => onToggleConnection(row.connectionId)}
                />
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: row.color ?? 'var(--color-foreground-tertiary)' }}
                />
                <button
                  type="button"
                  onClick={() => onToggleConnection(row.connectionId)}
                  className="flex-1 min-w-0 text-left text-xs truncate cursor-pointer"
                  style={{
                    color:
                      row.state === 'none'
                        ? 'var(--color-foreground-tertiary)'
                        : 'var(--color-foreground)'
                  }}
                >
                  {row.name}
                </button>
                {row.databases.length === 0 ? (
                  <span
                    className="text-10 font-mono shrink-0"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                    title="Sync this connection in the sidebar to pick single databases"
                  >
                    no databases synced
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid={`mcp-scope-expand-${row.connectionId}`}
                    onClick={() => onToggleExpanded(row.connectionId)}
                    aria-expanded={row.expanded}
                    aria-label={`${row.expanded ? 'Hide' : 'Show'} the databases of ${row.name}`}
                    className="flex items-center gap-1 text-10 font-mono px-1 py-0.5 rounded shrink-0 transition-colors cursor-pointer text-foreground-tertiary hover:text-foreground-secondary"
                  >
                    {row.state === 'partial'
                      ? `${row.databases.filter((db) => db.allowed).length}/${row.databases.length} dbs`
                      : `${row.databases.length} dbs`}
                    {row.expanded ? <MdExpandLess size={13} /> : <MdExpandMore size={13} />}
                  </button>
                )}
              </div>
              {row.expanded && (
                <div
                  className="py-1"
                  style={{
                    backgroundColor: 'var(--color-background-tertiary)',
                    borderTop: '1px solid var(--color-border)'
                  }}
                >
                  {row.providerId === 'clickhouse' && (
                    // A ClickHouse statement can name any database: say what holds.
                    <p
                      data-testid={`mcp-scope-clickhouse-note-${row.connectionId}`}
                      className="pl-9 pr-3 py-1 text-11 text-foreground-tertiary"
                    >
                      Assistants are refused a ClickHouse query that names another database or a
                      table function. A dictionary function or a view still reads what it names.
                    </p>
                  )}
                  {row.databases.map((db) => (
                    <div
                      key={db.name}
                      className="flex items-center gap-2 pl-9 pr-3 py-1 transition-colors hover:bg-hover"
                    >
                      <Checkbox
                        size="sm"
                        ariaLabel={`${db.label ?? db.name} on ${row.name} — reachable by assistants`}
                        data-testid={`mcp-scope-database-${row.connectionId}-${db.name}`}
                        checked={db.allowed}
                        onChange={() => onToggleDatabase(row.connectionId, db.name)}
                      />
                      {/* Toggling from the name too, without nesting a label in a label. */}
                      <button
                        type="button"
                        onClick={() => onToggleDatabase(row.connectionId, db.name)}
                        className="flex-1 min-w-0 text-left text-11 font-mono truncate cursor-pointer"
                        style={{
                          color: db.allowed
                            ? 'var(--color-foreground-secondary)'
                            : 'var(--color-foreground-tertiary)'
                        }}
                      >
                        {db.label ?? db.name}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      {inScope === 0 ? (
        /* `AlertBox`, not a hand-rolled warning treatment. */
        <div data-testid="mcp-scope-warning">
          <AlertBox variant="warning">
            Nothing is selected, so AI tools can neither see nor reach any of your data.
          </AlertBox>
        </div>
      ) : (
        <p className="text-xs text-foreground-tertiary">
          <span className="font-mono">
            {inScope}/{rows.length}
          </span>{' '}
          connections in scope. The rest stay hidden from AI tools, which are refused if they ask
          for one by name.
        </p>
      )}
    </>
  );
};
