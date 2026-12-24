/**
 * The export of the activity list: the whole result of a filter, not the page a window shows. The
 * sidecar writes it to the file the user picked, page by page, so a long history keeps memory flat.
 *
 * - The pages come from one snapshot, through the list's own cursor, so a row that begins during
 *   the export is not in it and no row is written twice.
 * - Each page reads its rows' steps in one query, and the export yields to the sidecar between
 *   two pages, so a long history neither costs a read per row nor holds every other request. A
 *   closed request stops it between two pages.
 * - JSON is one array of rows, each with its steps. CSV is one line for each row, with its steps
 *   as `phase:outcome` text, and the operation and parent IDs, so an attempt in a flat file names
 *   its run.
 * - A captured request goes in only with `includeRequests`. A row keeps no secret: the stored
 *   row is already redacted, and the export adds nothing from outside it.
 * - A CSV cell that starts with `=`, `+`, `-`, `@`, a tab or a return gets a leading `'`, so a
 *   spreadsheet does not run it as a formula.
 */
import { closeSync, openSync, writeSync } from 'node:fs';
import type { ActivityFilter, ActivityRequest, ActivityRow, ActivityStep } from '@shared/activity';
import type { OperationLogsModel } from '../operationLogsModel';

export type ActivityExportFormat = 'json' | 'csv';

/** The rows a page of the export reads. */
const EXPORT_PAGE = 200;

const CSV_COLUMNS = [
  'startedAt',
  'finishedAt',
  'durationMs',
  'state',
  'category',
  'action',
  'provider',
  'connection',
  'origin',
  'source',
  'summary',
  'errorCode',
  'errorStage',
  'errorMessage',
  'steps',
  // The IDs tie a flat file's attempt to its run, and a reconnect says why and which.
  'operationId',
  'parentOperationId',
  'attempt',
  'reason',
  'request'
] as const;

/** One CSV cell: quoted when it needs it, with a formula guard. */
export function csvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function labelOf(row: ActivityRow): string {
  const target = row.targetSnapshot;
  return target.kind === 'app' ? (target.label ?? '') : target.label;
}

function csvLine(row: ActivityRow, steps: ActivityStep[], request: ActivityRequest | undefined) {
  const cells: Record<(typeof CSV_COLUMNS)[number], unknown> = {
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.durationMs,
    state: row.state,
    category: row.category,
    action: row.action,
    provider: row.providerId,
    connection: labelOf(row),
    origin: row.origin,
    source: row.source,
    summary: row.summary,
    errorCode: row.error?.code,
    errorStage: row.error?.phase,
    errorMessage: row.error?.message,
    steps: steps.map((step) => `${step.phase}:${step.outcome ?? 'open'}`).join(' '),
    operationId: row.operationId,
    parentOperationId: row.parentOperationId,
    attempt: row.attempt,
    reason: row.reason,
    request: request === undefined ? undefined : JSON.stringify(request)
  };
  return CSV_COLUMNS.map((column) => csvCell(cells[column])).join(',');
}

/**
 * Writes the export of `filter` to `path` and answers how many rows it wrote. `window` is the
 * view window the routes read with; no route sets one.
 */
export async function exportActivities(
  model: Pick<OperationLogsModel, 'listActivities' | 'stepsOfRows' | 'getActivity'>,
  input: {
    filter: ActivityFilter;
    window: number | undefined;
    format: ActivityExportFormat;
    includeRequests: boolean;
    path: string;
    /** Stops the export between two pages; the file keeps what was written. */
    signal?: AbortSignal;
  }
): Promise<number> {
  const file = openSync(input.path, 'w');
  let written = 0;
  try {
    const write = (text: string) => writeSync(file, text);
    write(input.format === 'json' ? '[' : `${CSV_COLUMNS.join(',')}\r\n`);
    let cursor: string | undefined;
    let boundary: string | undefined;
    do {
      const page = model.listActivities({
        filter: input.filter,
        window: input.window,
        pageSize: EXPORT_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
        ...(boundary === undefined ? {} : { boundary })
      });
      boundary = page.boundary ?? undefined;
      // One steps read for the page: its rows were read inside the window.
      const stepsByRow = model.stepsOfRows(page.rows.map((row) => row.operationId));
      for (const row of page.rows) {
        const steps = stepsByRow.get(row.operationId) ?? [];
        const request = input.includeRequests
          ? model.getActivity(row.logId, input.window)?.request
          : undefined;
        if (input.format === 'json') {
          const { requestPreview: _preview, ...listed } = row;
          const entry = { ...listed, steps, ...(request === undefined ? {} : { request }) };
          write(`${written === 0 ? '\n' : ',\n'}${JSON.stringify(entry)}`);
        } else {
          write(`${csvLine(row, steps, request)}\r\n`);
        }
        written++;
      }
      cursor = page.nextCursor ?? undefined;
      // The sidecar answers other requests between two pages, and a closed request stops here.
      await new Promise<void>((resolve) => setImmediate(resolve));
      input.signal?.throwIfAborted();
    } while (cursor !== undefined);
    if (input.format === 'json') write(written === 0 ? ']\n' : '\n]\n');
  } finally {
    closeSync(file);
  }
  return written;
}
