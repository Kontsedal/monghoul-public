interface TimingPopoverProps {
  executionTimeMs: number;
  connectionTimeMs?: number;
  serverTimeMs?: number;
  /** What the server read for the query, such as ClickHouse's `Read 3 rows, 1.2 KB`. */
  serverRead?: string;
  /** What the times are, such as an Explain run's round trip. */
  note?: string;
}

export const TimingPopover = ({
  executionTimeMs,
  connectionTimeMs,
  serverTimeMs,
  serverRead,
  note
}: TimingPopoverProps) => (
  <div style={{ minWidth: 140 }}>
    <div
      className="text-10 font-medium pb-1 mb-1.5 border-b"
      style={{ color: 'var(--color-foreground-secondary)', borderColor: 'var(--color-border)' }}
    >
      Timing breakdown
    </div>
    <div className="space-y-1">
      {connectionTimeMs !== undefined && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Connect
          </span>
          <span
            className="text-11 font-mono tabular-nums"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {connectionTimeMs}ms
          </span>
        </div>
      )}
      {connectionTimeMs !== undefined && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Query
          </span>
          <span
            className="text-11 font-mono tabular-nums"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {executionTimeMs - connectionTimeMs}ms
          </span>
        </div>
      )}
      {serverTimeMs !== undefined && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Server
          </span>
          <span
            className="text-11 font-mono tabular-nums"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {serverTimeMs}ms
          </span>
        </div>
      )}
      <div
        className="flex items-center justify-between gap-4 pt-1 mt-1 border-t"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <span
          className="text-11 font-medium"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          Total
        </span>
        <span
          className="text-11 font-mono tabular-nums font-medium"
          style={{ color: 'var(--color-foreground)' }}
        >
          {executionTimeMs}ms
        </span>
      </div>
      {serverRead !== undefined && (
        <div
          className="text-11 pt-1 mt-1 border-t whitespace-nowrap"
          style={{ color: 'var(--color-foreground-tertiary)', borderColor: 'var(--color-border)' }}
          data-testid="result-server-read"
        >
          {serverRead} on the server
        </div>
      )}
      {note !== undefined && (
        <div
          className="text-11 pt-1 mt-1 border-t"
          style={{
            color: 'var(--color-foreground-tertiary)',
            borderColor: 'var(--color-border)',
            maxWidth: 240
          }}
          data-testid="timing-note"
        >
          {note}
        </div>
      )}
    </div>
  </div>
);
