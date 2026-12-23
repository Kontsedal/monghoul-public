/**
 * The chart's rounding rule in the renderer: the saved chart and the chart editor's preview show
 * a note that names each field they round. The rule is `@shared/chart/chartExactness`, the one
 * `chart_set` uses; this module gives it the exact-type marks of the result the documents are
 * shown in now (`exactTypeIndex.ts`).
 */

import {
  exactMarkInDocument,
  exactTypesTruncatedFor
} from '@renderer/results/values/exactTypeIndex';
import {
  type ChartExactnessConfig,
  inexactChartFields,
  type ResultMarks,
  roundedChartNote
} from '@shared/chart/chartExactness';
import type { ChartFieldKinds } from './types';

/** The documents a SQL result became: their note names numeric values. */
const sqlDocuments = new WeakSet<object>();

/** Mark the chart documents of a SQL result (`sqlChartDocuments`). */
export function markSqlChartDocuments(docs: readonly object[]): void {
  for (const doc of docs) sqlDocuments.add(doc);
}

/** The marks of the result `docs` are shown in now. */
export function chartResultMarks(docs: readonly unknown[]): ResultMarks {
  return {
    markOf: (doc, _index, path) => exactMarkInDocument(doc, path),
    truncated: docs.length > 0 && exactTypesTruncatedFor(docs[0])
  };
}

/** What the chart rounds: the fields by name, and the full note that says why. */
export interface ChartRounding {
  fields: string[];
  note: string;
}

/**
 * The fields the chart rounds and the note shown with the chart, or `null` when the chart draws
 * every field exactly. With `fieldKinds`, a numeric-text field the chart reads as numbers is
 * checked as numbers too. The chart shows the field names on one line and the note on request, and
 * its saved image carries the note.
 */
export function chartRounding(
  docs: readonly unknown[],
  config: ChartExactnessConfig,
  fieldKinds?: ChartFieldKinds
): ChartRounding | null {
  const textNumbers = new Set<string>();
  for (const [path, kind] of fieldKinds ?? []) if (kind.numericText) textNumbers.add(path);
  const inexact = inexactChartFields(docs, config, chartResultMarks(docs), textNumbers);
  if (inexact.length === 0) return null;
  const first = docs[0];
  const sql = typeof first === 'object' && first !== null && sqlDocuments.has(first);
  return {
    fields: inexact.map((f) => f.field),
    note: roundedChartNote(inexact, sql ? 'sql' : 'mongodb')
  };
}

/** The note shown with the chart, or `null` when the chart draws every field exactly. */
export function chartRoundingNote(
  docs: readonly unknown[],
  config: ChartExactnessConfig,
  fieldKinds?: ChartFieldKinds
): string | null {
  return chartRounding(docs, config, fieldKinds)?.note ?? null;
}
