/**
 * How a scan reads outside the run: a stored row as `databaseMap.get` answers it, and the footer
 * line of a running scan. Both read the scan's state and change nothing.
 */

import { type DatabaseMapScan, SCAN_LIMITS } from '@shared/databaseMap/databaseMap';
import type { ScanRow } from '../databaseMapRepository';
import type { CollectionFacts, ScanSummary } from './scanRunner';

/**
 * A running scan as the map shows it, with its row's options: the row holds the last full scan's,
 * and a one-collection retry runs with its own smaller sample.
 */
export function liveScan(scan: DatabaseMapScan, row: ScanRow | null): DatabaseMapScan {
  return row?.options ? { ...scan, options: row.options } : scan;
}

/** A stored scan row, as `databaseMap.get` answers it. A row left `running` by a crash is stopped. */
export function scanFromRow(row: ScanRow): DatabaseMapScan {
  const summary = (row.summary ?? {}) as Partial<ScanSummary>;
  const facts = (row.collections ?? {}) as Record<string, CollectionFacts>;
  const done = new Set(row.checkpoint?.done ?? []);
  const remaining = Object.entries(facts).filter(
    ([name, fact]) => fact.kind !== 'view' && fact.status !== 'skipped' && !done.has(name)
  ).length;
  return {
    id: row.id,
    status: row.status === 'running' ? 'stopped' : row.status,
    options: row.options ?? { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: new Date(row.startedAt).toISOString(),
    ...(row.finishedAt ? { finishedAt: new Date(row.finishedAt).toISOString() } : {}),
    // A row from 1.14.0 has no run time, so its start to its end is the nearest number it has.
    elapsedMs: summary.elapsedMs ?? (row.finishedAt ? row.finishedAt - row.startedAt : 0),
    progress: {
      ...(summary.progress ?? { collectionsDone: done.size, collectionsTotal: 0 }),
      current: undefined
    },
    budget: summary.budget ?? {
      valuesChecked: 0,
      valuesBudget: SCAN_LIMITS.valuesPerScan,
      commands: 0
    },
    found: summary.found ?? { verified: 0, likely: 0 },
    gaps: summary.gaps ?? [],
    ...(summary.error ? { error: summary.error } : {}),
    remaining
  };
}

/** The footer row's second line: what the one running command is doing. */
export function describeCurrent(
  current: DatabaseMapScan['progress']['current'],
  scan: DatabaseMapScan
): string {
  const lead = `${scan.progress.collectionsDone} of ${scan.progress.collectionsTotal} collections`;
  if (!current) return lead;
  switch (current.step) {
    case 'sampling':
      return `${lead} · sampling ${current.collection}${current.total ? `, ${current.done ?? 0} of ${current.total}` : ''}`;
    case 'checking':
      return `${lead} · checking ${current.collection}.${current.path ?? ''} against ${current.target ?? ''}`;
    default:
      return `${lead} · reading ${current.collection}`;
  }
}
