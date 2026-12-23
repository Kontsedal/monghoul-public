import type { QueryLogEntry } from '@shared/types';
import { memo, useState } from 'react';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';

/**
 * Authored Capitalized, not lowercase strings put through `uppercase`.
 *
 * A level names the one message beside it, which `guides/ui-guide.md` puts in the
 * Capitalized-with-no-transform row rather than the uppercase-heading row. Spaced caps in the
 * panel's mono font are banned there, because the mono's advance is already uniform and the
 * letter-spacing applies twice.
 */
const LEVEL_LABEL: Record<QueryLogEntry['level'], string> = {
  log: 'Log',
  info: 'Info',
  warn: 'Warn',
  error: 'Error',
  debug: 'Debug'
};

const LEVEL_COLOR: Record<QueryLogEntry['level'], string> = {
  log: 'var(--color-foreground-secondary)',
  info: 'var(--color-info)',
  warn: 'var(--color-warning)',
  error: 'var(--color-error)',
  debug: 'var(--color-foreground-tertiary)'
};

/**
 * Collapsible panel that surfaces `console.log` / `print` / `printjson` output
 * captured during query execution. Stays silent when the buffer is empty so it
 * doesn't steal vertical space from the result. Expanded by default if any
 * entry is `warn` or `error` so the user notices.
 */
export const LogsPanel = memo(function LogsPanel({ logs }: { logs: QueryLogEntry[] }) {
  const hasIssues = logs.some((l) => l.level === 'warn' || l.level === 'error');
  const [expanded, setExpanded] = useState(hasIssues);

  if (logs.length === 0) return null;

  return (
    <div
      className="border-b text-11"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1.5 w-full px-3 py-1.5 hover:opacity-80"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        {expanded ? <MdExpandMore size={16} /> : <MdChevronRight size={16} />}
        <span className="font-medium">
          Console output — {logs.length} {logs.length === 1 ? 'entry' : 'entries'}
        </span>
        {hasIssues && !expanded && (
          <span
            className="ml-2 px-1.5 py-0.5 rounded text-9 font-bold"
            style={{
              backgroundColor: 'var(--color-warning-background)',
              color: 'var(--color-warning)'
            }}
          >
            {logs.filter((l) => l.level === 'warn' || l.level === 'error').length} issue
            {logs.filter((l) => l.level === 'warn' || l.level === 'error').length === 1 ? '' : 's'}
          </span>
        )}
      </button>
      {expanded && (
        <div
          className="max-h-64 overflow-y-auto px-3 pb-2 font-mono whitespace-pre-wrap break-words"
          style={{ color: 'var(--color-foreground)' }}
        >
          {logs.map((entry, i) => (
            <div
              // Logs are append-only within a single run — the index is a stable key.
              key={`${entry.ts}-${i}`}
              className="py-0.5 flex gap-2"
            >
              <span
                className="shrink-0 font-semibold text-10 pt-0.5"
                style={{ color: LEVEL_COLOR[entry.level], minWidth: 42 }}
              >
                {LEVEL_LABEL[entry.level]}
              </span>
              <span className="flex-1">{entry.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
