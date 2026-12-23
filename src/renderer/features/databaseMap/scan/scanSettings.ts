/**
 * The choices for a scan's time limit and sample size, and the words that state them.
 * The first-run screen offers them as two selects, and the toolbar's scan settings menu offers
 * them after the first scan.
 */
import { NO_DEADLINE, type ScanOptions } from '@shared/databaseMap/databaseMap';

/** The documents per collection a scan can sample. */
export const SAMPLE_SIZES = [50, 100, 250, 500, 1000];

/** The time limit in words: "2 min", "90 s", or "No limit". One unit word everywhere. */
export function deadlineText(seconds: number): string {
  if (seconds === NO_DEADLINE) return 'No limit';
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
}

// A large database can need longer than any fixed limit. The scan still stops on Stop, on the
// footer's Cancel and when the tab closes, and each command keeps its 3-second limit.
export const DEADLINES = [60, 120, 300, 600, NO_DEADLINE].map((seconds) => ({
  seconds,
  label: deadlineText(seconds)
}));

/** The sample size with its noun, as the button and the tooltip say it: "1 document". */
function sampleText(size: number, unit: ScanUnit): string {
  const noun = unit === 'values' ? 'value' : 'document';
  return `${size.toLocaleString()} ${noun}${size === 1 ? '' : 's'}`;
}

/** The check's label, on the first-run screen and in the menu. */
export const VERIFY_LABEL = 'Check references against the data';

/**
 * What the sample size counts: a MongoDB scan samples documents per collection, and a SQL map's
 * Scan checks values per line (`postgresqlScan.ts`). A SQL Scan always checks the values, so it
 * has no check to turn off.
 */
export type ScanUnit = 'documents' | 'values';

/** The menu's heading of the sample size, by unit. */
export const SAMPLE_HEADING: Record<ScanUnit, string> = {
  documents: 'Documents per collection',
  values: 'Values per line'
};

/**
 * The settings as the toolbar states them: "2 min, 100 documents", or "2 min, 100 values" on a SQL
 * map. A MongoDB scan with no check against the data says so, because the seed keeps it off in
 * every new tab.
 */
export function scanSettingsText(options: ScanOptions, unit: ScanUnit = 'documents'): string {
  const text = `${deadlineText(options.deadlineSeconds)}, ${sampleText(options.sampleSize, unit)}`;
  return options.verify || unit === 'values' ? text : `${text}, no data check`;
}

/** The same settings in a full sentence, for the button's tooltip. */
export function scanSettingsTitle(options: ScanOptions, unit: ScanUnit = 'documents'): string {
  const seconds = options.deadlineSeconds;
  const limit =
    seconds === NO_DEADLINE ? 'runs with no time limit' : `stops after ${deadlineText(seconds)}`;
  const size = sampleText(options.sampleSize, unit);
  if (unit === 'values') return `The next scan ${limit} and checks ${size} per line`;
  const check = options.verify
    ? 'checks references against the data'
    : 'does not check references against the data';
  return `The next scan ${limit}, samples ${size} per collection and ${check}`;
}
