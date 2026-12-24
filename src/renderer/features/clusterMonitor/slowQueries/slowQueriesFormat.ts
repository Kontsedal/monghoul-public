import type { SortState } from './slowQueries.helpers';

// Pure formatting helpers for the SlowQueries view: no React, state or context, just value to
// display string.

/** Human-readable duration from whole seconds (+ microseconds for sub-second). */
export function formatDuration(secs: number, micros: number): string {
  if (secs >= 3600) {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return `${h}h ${m}m`;
  }
  if (secs >= 60) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}m ${s}s`;
  }
  if (secs >= 1) return `${secs.toFixed(1)}s`;
  if (micros > 0) return `${(micros / 1000).toFixed(1)}ms`;
  return '< 1ms';
}

/**
 * A PostgreSQL duration in seconds, with its fraction: `750ms`, `12.5s`,
 * `1m 1s`, `2h 3m`. MongoDB keeps `formatDuration`.
 */
export function formatSessionDuration(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${whole % 60}s`;
  return `${Math.floor(whole / 3600)}h ${Math.floor((whole % 3600) / 60)}m`;
}

/** The statement of a collapsed row: one line, its spaces joined, cut to `max` characters. */
export function statementPreview(text: string, max = 80): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}\u2026` : line;
}

/** Human-readable duration from milliseconds. */
export function formatMillis(ms: number): string {
  if (ms >= 3600000) {
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    return `${h}h ${m}m`;
  }
  if (ms >= 60000) {
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${m}m ${s}s`;
  }
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

/** Theme color var for a duration in seconds (error / warning / normal). */
export function durationColor(secs: number): string {
  if (secs >= 60) return 'var(--color-error)';
  if (secs >= 10) return 'var(--color-warning)';
  return 'var(--color-foreground)';
}

/** Theme color var for a duration in milliseconds (error / warning / normal). */
export function millisColor(ms: number): string {
  if (ms >= 60000) return 'var(--color-error)';
  if (ms >= 10000) return 'var(--color-warning)';
  return 'var(--color-foreground)';
}

/** Stable key for an operation row. */
export function opKey(op: { opid: string | number; key?: string }): string {
  return op.key ?? String(op.opid);
}

/** Pretty-printed JSON, falling back to String() on unserializable input. */
export function formatJSON(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** aria-sort value for a sortable column header. */
export function ariaSortValue(
  sort: SortState<string>,
  sortKey: string
): 'ascending' | 'descending' | 'none' {
  if (sort.key !== sortKey) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

/**
 * A statement's time in milliseconds: pg_stat_statements keeps fractions of a
 * millisecond, so a short time keeps two decimals and a long one reads as `formatMillis`.
 */
export function formatStatementTime(ms: number): string {
  if (ms >= 1000) return formatMillis(ms);
  if (ms >= 10) return `${Math.round(ms)}ms`;
  return `${ms.toFixed(2)}ms`;
}
