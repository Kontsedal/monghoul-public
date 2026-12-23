/**
 * Display formatters shared across the renderer. Relative time uses `Intl.RelativeTimeFormat` with
 * `style: 'narrow'`, which emits the same compact strings as a hand-rolled formatter (`5m ago`), so
 * fixed-width cells still fit. One difference: Intl groups digits (`1,009d ago`), pinned in
 * `formatters.client.test.ts`.
 *
 * - `formatDate` and `formatDateAbsolute` (`utils/dateDisplayFormat.tsx`) format values inside
 *   documents.
 * - `formatRelativeTime` is the chrome label for an ISO date string.
 * - `timeAgo` is the same for a millisecond timestamp. Its two compound bands (`2m 30s ago`, `1h
 *   15m ago`) are built by hand, because Intl has no compound form.
 *
 * The formatter is cached at module scope, because these render per row.
 */

/** Cached because `Intl.RelativeTimeFormat` construction is not free and these render per row. */
const NARROW_RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'always', style: 'narrow' });

/**
 * `5m ago` for `(5, 'minute')`.
 *
 * `numeric: 'always'` rather than `'auto'` on purpose: `auto` turns 1 into "last minute" and 0 into
 * "this minute", and the call sites below have their own words for the low end (`just now`, `now`)
 * that they choose per style.
 */
const relativeNarrow = (value: number, unit: Intl.RelativeTimeFormatUnit): string =>
  NARROW_RELATIVE.format(-value, unit);

// Format bytes to human-readable size
export const formatBytes = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${Number.parseFloat((bytes / k ** i).toFixed(1))} ${sizes[i]}`;
};

// Format date to readable format
export const formatDateTime = (dateStr: string): string => {
  const date = new Date(dateStr);
  return date.toLocaleString();
};

// Format relative time (e.g., "2h ago", "3d ago")
export const formatRelativeTime = (dateStr: string): string => {
  const now = Date.now();
  const date = new Date(dateStr).getTime();
  const diffMs = now - date;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffDay > 0) return relativeNarrow(diffDay, 'day');
  if (diffHr > 0) return relativeNarrow(diffHr, 'hour');
  if (diffMin > 0) return relativeNarrow(diffMin, 'minute');
  return 'just now';
};

// Format large numbers with compact suffixes (e.g., 1.2K, 3.5M)
export const formatCount = (n: number): string => {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
};

// Format duration in milliseconds to human-readable format
export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = ((ms % 60000) / 1000).toFixed(0);
  return `${minutes}m ${seconds}s`;
};

/**
 * How much precision an elapsed-time label needs. Required, so a new caller cannot pick one by
 * accident.
 *
 * - `coarse`: one unit, `now` under five seconds, up to days (the MCP access log).
 * - `clock`: one unit up to the hour, then `1h 12m ago` (slow-query history).
 * - `fine`: seconds kept through the minute band, `2m 15s ago`, for points seconds apart (the
 *   sparkline tooltip).
 */
export type TimeAgoStyle = 'coarse' | 'clock' | 'fine';

/**
 * Elapsed-time label for a millisecond timestamp, in one of the three styles. Elapsed seconds are
 * rounded, not floored. A timestamp slightly in the future (the sidecar's clock ahead of the
 * renderer's) is clamped to zero, not `-1s ago`. `now` is injectable for tests.
 */
export const timeAgo = (timestamp: number, style: TimeAgoStyle, now = Date.now()): string => {
  const secs = Math.max(0, Math.round((now - timestamp) / 1000));

  if (style === 'coarse' && secs < 5) return 'now';
  if (secs < 60) return relativeNarrow(secs, 'second');

  const mins = Math.floor(secs / 60);
  if (mins < 60) {
    // The `fine` compound is hand-built: Intl formats ONE unit, so two calls would read
    // "2m ago 30s ago". It is one of exactly two such strings left in the renderer.
    return style === 'fine' ? `${mins}m ${secs % 60}s ago` : relativeNarrow(mins, 'minute');
  }

  const hours = Math.floor(mins / 60);
  if (style === 'coarse') {
    return hours < 24
      ? relativeNarrow(hours, 'hour')
      : relativeNarrow(Math.floor(hours / 24), 'day');
  }
  // The other compound, for the same reason.
  return `${hours}h ${mins % 60}m ago`;
};

/**
 * A percentage that stays honest near zero: `toFixed(0)` shows `0%` for the explain view's 0.002%
 * efficiency or a 0.29% connection usage, which looks unwired.
 *
 * - Exact zero stays `0%`.
 * - Anything positive below 0.1 is `<0.1%`.
 * - Below 10 keeps one decimal.
 * - Above that, whole numbers.
 */
export const formatPercent = (value: number): string => {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0%';
  if (value < 0) return `${Math.round(value)}%`;
  if (value < 0.1) return '<0.1%';
  if (value < 10) return `${value.toFixed(1)}%`;
  return `${Math.round(value)}%`;
};
