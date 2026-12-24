/**
 * Import keys into a Redis database from an Export keys file. One `import` operation with Stop,
 * one log row and a toast, as Export keys.
 *
 * The import holds one connection of the profile's pool, leased with no stop signal, so a Stop
 * ends the run between keys and the key in flight is written whole. Each key is one
 * pipeline of `MULTI`, its block and `EXEC`; skip mode first reads `WATCH` and `EXISTS`, so a key
 * that exists is kept and one another client makes before EXEC is not overwritten.
 * There is no write receipt: the import is one operation with one log row. Every error
 * text is scrubbed before it reaches the toast, the operation, the log row or the app log.
 */
import { basename } from 'node:path';
import { ACTIVITY_BOUNDS } from '@shared/activity';
import {
  importFaultsText,
  importSummaryText,
  noImportCounts,
  noImportLines,
  RD_IMPORT_KEPT_LINES,
  RD_IMPORT_TIME_MS,
  REDIS_IMPORT_FAULTS,
  type RedisImportCount,
  type RedisImportEnd,
  type RedisImportFault,
  type RedisImportLines,
  type RedisImportMode
} from '@shared/providers/redis/redisKeysImport';
import { truncateUtf8 } from '../../operations/activity/activitySchema';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { type FeatureContext, runOuterOperation } from '../../operations/outerOperation';
import { broadcastEvent } from '../../platform/eventBus';
import { logger, serializeError } from '../../platform/logger';
import type { RedisConnections, RedisLease } from '../../providers/redis/client/redisConnections';
import { RedisConnectionError, RedisServerError } from '../../providers/redis/client/redisErrors';
import type { RedisArgument } from '../../providers/redis/client/redisReplies';
import { redisKeysImportPayload } from '../../providers/redis/redisTrack';
import type { RedisRunProfile } from '../../providers/redis/run/redisConsoleRun';
import {
  classifyImportReplies,
  errorOutcome,
  type RedisImportOutcome,
  redisImportBlock
} from '../../providers/redis/transfer/redisKeysImportBlock';
import type { RedisImportRecord } from '../../providers/redis/transfer/redisKeysImportLines';
import { parseImportLine } from '../../providers/redis/transfer/redisKeysImportLines';
import { getTelemetry, TelemetryEvents } from '../../telemetry';
import { scrubRedisExportError } from '../export/redisKeysExport';
import { importFileLines } from './redisKeysImportFile';

/** Progress updates at most this often. */
const PROGRESS_MS = 250;
/** After this many keys refused and none written, the user's rights are the problem: the run ends. */
const DENIED_STOP = 20;

export interface RedisKeysImportDeps {
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  connections: Pick<RedisConnections, 'lease'>;
  now?: () => number;
}

export interface RedisKeysImportInput {
  profile: RedisRunProfile;
  database: number;
  mode: RedisImportMode;
  operationId: string;
  filePath: string;
  /** The file's size in bytes, for the progress. */
  size: number;
  source: 'sidebar';
}

export interface RedisImportSummary {
  counts: Record<RedisImportCount, number>;
  ended: RedisImportEnd;
  /**
   * The first lines of each fault: a line not valid with its reason, a key not written with the
   * server's prefix. Never a line's text.
   */
  lines: RedisImportLines;
  /** The lines between the header and the summary, read so far. */
  keyLines: number;
  /** The keys the file's summary says it holds, once the run reads that line. */
  fileKeys: number | null;
}

/** The import's title: "Import keys into db9". */
const importKeysTitle = (database: number) => `Import keys into db${database}`;

/** The import's secrets: the profile's passwords. */
function secretsOf(profile: RedisRunProfile): string[] {
  const { password, sshPassword } = profile.target;
  return [password, sshPassword].filter(
    (secret): secret is string => typeof secret === 'string' && secret.length > 0
  );
}

/** The error the operation reports: a stop as it is, else scrubbed with its code kept. */
function reportedError(error: unknown, secrets: readonly string[], signal: AbortSignal): unknown {
  if (signal.aborted) return error;
  const text = error instanceof Error ? error.message : String(error);
  const scrubbed = new Error(scrubRedisExportError(text, secrets));
  if (error instanceof RedisServerError) scrubbed.name = error.prefix;
  if (error instanceof RedisConnectionError)
    scrubbed.name = `CONNECTION_${error.failure.toUpperCase()}`;
  return scrubbed;
}

const word = (text: string) => new TextEncoder().encode(text);

/** "118 keys were written before it." */
const writtenBefore = (written: number) =>
  `${written.toLocaleString('en-US')} ${written === 1 ? 'key was' : 'keys were'} written before it.`;

/** How one key ended, and `existed` for a key skip mode kept. */
type KeyOutcome = RedisImportOutcome | { kind: 'existed' };

/** The run of one file on one lease; the operation wraps it. Exported for its tests. */
export async function importKeys(
  deps: RedisKeysImportDeps,
  input: RedisKeysImportInput,
  context: FeatureContext,
  onProgress: (counts: Record<RedisImportCount, number>, bytesRead: number) => void
): Promise<RedisImportSummary> {
  const now = deps.now ?? Date.now;
  const { profile, database, operationId, mode } = input;
  const deadlineAt = now() + RD_IMPORT_TIME_MS;
  // No stop signal: a Stop ends the run between keys, and the key in flight is whole.
  const lease: RedisLease = await deps.connections.lease(profile.target, {
    operationId,
    database,
    deadlineAt: deadlineAt + 60_000
  });
  context.registerResourceCleanup(() => lease.release());
  const send = (commands: Uint8Array[][]) =>
    lease.connection.pipeline(commands as RedisArgument[][]);
  const counts = noImportCounts();
  const lines = noImportLines();
  let keyLines = 0;
  let fileKeys: number | null = null;
  let ended: RedisImportEnd = 'complete';
  let noJson = false;
  /** A fault counts, and its first lines are kept, so the user can find them. */
  const fault = (kind: RedisImportFault, line: number, reason: string) => {
    counts[kind]++;
    if (lines[kind].length < RD_IMPORT_KEPT_LINES) lines[kind].push({ line, reason });
  };
  const invalid = (line: number, reason: string) => fault('invalid', line, reason);
  /** One key: skip mode's WATCH and EXISTS first, then the block in MULTI and EXEC. */
  const writeKey = async (record: RedisImportRecord): Promise<KeyOutcome> => {
    if (mode === 'skip') {
      const [watched, exists] = await send([
        [word('WATCH'), record.key],
        [word('EXISTS'), record.key]
      ]);
      // A refused or failed read never counts as absent: the key is kept.
      const refused = [watched, exists].find((reply) => reply?.kind === 'error');
      if (refused?.kind === 'error' || exists?.kind !== 'integer') {
        await send([[word('UNWATCH')]]);
        return refused?.kind === 'error'
          ? errorOutcome(refused)
          : { kind: 'failed', prefix: 'ERR' };
      }
      if (exists.text !== '0') {
        await send([[word('UNWATCH')]]);
        return { kind: 'existed' };
      }
    }
    const replies = await send([
      [word('MULTI')],
      ...redisImportBlock(record, mode),
      [word('EXEC')]
    ]);
    return classifyImportReplies(replies, mode);
  };
  for await (const read of importFileLines(input.filePath)) {
    if (context.signal.aborted) {
      ended = 'stopped';
      break;
    }
    if (now() >= deadlineAt) {
      ended = 'time';
      break;
    }
    onProgress(counts, read.bytesRead);
    if ('bad' in read) {
      keyLines++;
      invalid(read.line, read.bad);
      continue;
    }
    const parsed = parseImportLine(read.text);
    if (parsed.kind === 'header') continue;
    if (parsed.kind === 'summary') {
      const keys = parsed.summary['keys'];
      fileKeys = typeof keys === 'number' ? keys : null;
      continue;
    }
    keyLines++;
    if (parsed.kind === 'invalid') {
      invalid(read.line, parsed.reason);
      continue;
    }
    if (parsed.kind === 'expired') {
      counts.expired++;
      continue;
    }
    const { record } = parsed;
    // A server with no JSON module refuses every JSON key: one try is enough.
    if (record.value.type === 'json' && noJson) {
      fault('unsupported', read.line, 'module');
      continue;
    }
    let outcome: KeyOutcome;
    try {
      outcome = await writeKey(record);
    } catch (error) {
      // The key in flight may be written in part: the words name its line.
      if (error instanceof RedisConnectionError) {
        throw new RedisConnectionError(
          error.failure,
          `The connection was lost at line ${read.line.toLocaleString('en-US')}. The key on that line may be written in part. ${writtenBefore(counts.written)}`
        );
      }
      throw error;
    }
    switch (outcome.kind) {
      case 'existed':
        counts.existed++;
        break;
      case 'written':
        counts.written++;
        if (outcome.replaced) counts.replaced++;
        break;
      case 'conflict':
        counts.conflict++;
        break;
      case 'denied':
        fault('denied', read.line, outcome.prefix);
        // The user's rights, not a key: the run ends with the server's word.
        if (counts.denied >= DENIED_STOP && counts.written === 0) {
          throw new Error(
            `The server refused ${DENIED_STOP} keys and wrote none (NOPERM). The user may not write this database.`
          );
        }
        break;
      case 'unsupported':
        fault('unsupported', read.line, 'module');
        if (record.value.type === 'json') noJson = true;
        break;
      case 'failed':
        fault('failed', read.line, outcome.prefix);
        break;
      case 'stop':
        throw new Error(
          `The server stopped taking writes at line ${read.line.toLocaleString('en-US')}: ${outcome.message} ${writtenBefore(counts.written)}`
        );
    }
  }
  return { counts, ended, lines, keyLines, fileKeys };
}

/** What happened to the keys, the lines to fix and a summary that does not match: no file name. */
function endFacts(summary: RedisImportSummary): string {
  const { counts, fileKeys, keyLines } = summary;
  // Only a run that read every line can say the file holds fewer or more key lines.
  const mismatch =
    summary.ended === 'complete' && fileKeys !== null && fileKeys !== keyLines
      ? ` The file's summary says ${fileKeys.toLocaleString('en-US')} keys, but the file holds ${keyLines.toLocaleString('en-US')} key lines.`
      : '';
  return `${importSummaryText(counts, summary.ended, summary.lines)}${mismatch}`;
}

/**
 * The end toast: the file, the database, what happened to the keys, the lines to fix, a summary
 * that does not match the file, and "Scan again" for an open key browser.
 */
export function importEndText(
  database: number,
  fileName: string,
  summary: RedisImportSummary
): string {
  const scan = summary.counts.written > 0 ? ' Scan again to see the keys.' : '';
  return `Imported keys into db${database} from ${fileName}. ${endFacts(summary)}${scan}`;
}

/** The toast lists lines to fix: it stays until it is dismissed. */
const listsLines = (summary: RedisImportSummary) =>
  REDIS_IMPORT_FAULTS.some((kind) => summary.lines[kind].length > 0);

/** The Stop toast: what was written and stays, and the lines to fix it met. */
export function importStopText(database: number, summary: RedisImportSummary): string {
  const { written } = summary.counts;
  const scan = written > 0 ? ' Scan again to see the keys.' : '';
  return `Import into db${database} stopped. ${writtenBefore(written)} They stay. The rest of the file was not read.${importFaultsText(summary.counts, summary.lines)}${scan}`;
}

/** The keys the user would call failed: not written for a fault of the line or the server. */
const faults = (counts: Record<RedisImportCount, number>) =>
  counts.invalid + counts.denied + counts.unsupported + counts.failed;
/** The keys kept because they exist: before the import, or made by another client during it. */
const kept = (counts: Record<RedisImportCount, number>) => counts.existed + counts.conflict;

/** Starts the import and answers at once; the operation runs on. */
export function startRedisKeysImport(deps: RedisKeysImportDeps, input: RedisKeysImportInput): void {
  const { operationsModel } = deps;
  const { profile, database, operationId, filePath } = input;
  const facts = transferFacts({ format: 'jsonl', path: filePath });
  const secrets = secretsOf(profile);
  const title = importKeysTitle(database);
  let counts = noImportCounts();
  let lastProgress = 0;
  /** The run's end in words for the log row, which holds no file name. */
  let endText: string | undefined;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'import',
      title,
      connectionId: profile.id,
      configRevision: profile.target.revision,
      progressDescription: 'Starting import…',
      determinate: true,
      quiet: false,
      onSuccess: [{ type: 'toast:show', payload: { message: title, level: 'success' } }],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: 'redis',
          category: 'transfer',
          action: 'import',
          origin: 'user',
          source: input.source,
          connectionId: profile.id,
          // No key, value or file name in the row.
          target: {
            kind: 'saved',
            version: 1,
            profileId: profile.id,
            configRevision: profile.target.revision,
            label: profile.name
          }
        },
        // A stop keeps what was written: the counts go in the row for every end.
        finish: ({ status, error }) => {
          const row = {
            counts: { affected: String(counts.written) },
            transfer: {
              ...facts,
              ...(faults(counts) > 0 ? { failed: String(faults(counts)) } : {}),
              // A conflict is a key another client made during the import: kept, as one that existed.
              ...(kept(counts) > 0 ? { duplicates: String(kept(counts)) } : {}),
              // The lines to fix stay in the log after the toast goes.
              ...(endText === undefined
                ? {}
                : { endText: truncateUtf8(endText, ACTIVITY_BOUNDS.messageBytes).text })
            }
          };
          if (status !== 'failed' || profile.storeResultDocs !== 'off') return row;
          // A profile that keeps no result data keeps no server words in the log.
          return {
            ...row,
            error: {
              code: 'OPERATION_FAILED',
              message: `The import of keys failed (${
                error instanceof Error && error.name !== 'Error' ? error.name : 'OPERATION_FAILED'
              }).`
            }
          };
        }
      },
      log: async ({ status, durationMs, error }) => {
        if (status === 'completed') {
          getTelemetry().track(
            TelemetryEvents.IMPORT_COMPLETED,
            redisKeysImportPayload(counts.written, kept(counts) + faults(counts), durationMs)
          );
          return;
        }
        if (status === 'failed') {
          getTelemetry().track(TelemetryEvents.IMPORT_FAILED, {
            provider: 'redis',
            format: 'jsonl',
            error_category:
              error instanceof Error && error.name !== 'Error' ? error.name : 'OPERATION_FAILED'
          });
          logger.error({ operationId, error: serializeError(error) }, 'Redis keys import failed');
        }
      }
    },
    async (context) => {
      try {
        const summary = await importKeys(deps, input, context, (now, bytesRead) => {
          counts = now;
          const at = (deps.now ?? Date.now)();
          if (at - lastProgress < PROGRESS_MS) return;
          lastProgress = at;
          operationsModel.updateProgress(
            operationId,
            input.size > 0 ? Math.min(99, Math.floor((bytesRead * 100) / input.size)) : null,
            `Imported ${now.written.toLocaleString('en-US')} ${now.written === 1 ? 'key' : 'keys'}`
          );
        });
        counts = summary.counts;
        // A Stop between keys ends as a stop: what was written stays.
        const persist = listsLines(summary) ? { persist: true as const } : {};
        if (summary.ended === 'stopped') {
          endText = importStopText(database, summary);
          // A Stop's own toast says only "cancelled": this one says what stays.
          broadcastEvent({
            type: 'toast:show',
            payload: { message: endText, level: 'info', ...persist }
          });
          context.signal.throwIfAborted();
        }
        endText = endFacts(summary);
        const message = importEndText(database, basename(filePath), summary);
        // The operation's final text is the end toast's, so the footer shows the lines too.
        operationsModel.updateProgress(operationId, 99, message);
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message,
              level: summary.ended === 'complete' && faults(counts) === 0 ? 'success' : 'info',
              ...persist
            }
          }
        ]);
        return summary;
      } catch (error) {
        throw reportedError(error, secrets, context.signal);
      }
    }
  ).catch(() => {});
}
