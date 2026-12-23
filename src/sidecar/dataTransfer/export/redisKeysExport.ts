/**
 * Export keys of a Redis database to a JSON lines file. One `export` operation with Stop, one log
 * row and a toast, as a SQL table export.
 *
 * The export holds one connection of the profile's pool for its whole run. It scans the database
 * with the user's pattern and type, a fresh scan from cursor 0, and reads each new key whole
 * (`redisKeysExportRead.ts`). The file is written as `<name>.<operation>.part` and takes its name
 * when the summary line is written, so a stop or a failure never leaves part of a database under
 * the chosen name. The rename is the commit point: from the moment it starts, the export
 * takes no Stop, so a done export keeps its file and a Stop before it leaves the old file as it
 * was. A part file the export cannot remove is named to the user in a toast.
 *
 * Every error text passes `scrubRedisExportError` before it reaches the toast, the operation, the
 * log row or the app log, because a server can echo a password or a pattern.
 */
import { createWriteStream } from 'node:fs';
import { basename } from 'node:path';
import {
  exportSkipText,
  noSkips,
  REDIS_KEYS_EXPORT_VERSION,
  type RedisExportEnd,
  type RedisExportSummary
} from '@shared/providers/redis/redisKeysExport';
import { RD_EXPORT } from '@shared/providers/redis/redisLimits';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { type FeatureContext, runOuterOperation } from '../../operations/outerOperation';
import { broadcastEvent } from '../../platform/eventBus';
import { logger, serializeError } from '../../platform/logger';
import { withoutEchoedArgs } from '../../providers/command/commandRedaction';
import { hideSecrets } from '../../providers/profile/secretText';
import { runRedisScan } from '../../providers/redis/catalog/redisScan';
import type { RedisConnections, RedisLease } from '../../providers/redis/client/redisConnections';
import { RedisConnectionError, RedisServerError } from '../../providers/redis/client/redisErrors';
import type { RedisArgument } from '../../providers/redis/client/redisReplies';
import { redisKeysExportPayload } from '../../providers/redis/redisTrack';
import type { RedisRunProfile } from '../../providers/redis/run/redisConsoleRun';
import {
  headerLineOf,
  keyLineOf,
  summaryLineOf
} from '../../providers/redis/transfer/redisKeysExportLines';
import {
  ExportDeadline,
  type ExportSend,
  readExportFacts,
  readExportKey
} from '../../providers/redis/transfer/redisKeysExportRead';
import { getTelemetry, TelemetryEvents } from '../../telemetry';
import { writeChunk } from './exportWriters';
import { movePart, PartKeptError, partPathOf, removePartialFile } from './partFile';

/** The bounds of one scan action of the export: the browser's, on the export's own connection. */
const SCAN_BOUNDS = { newKeys: 1_000, keyBytes: 4 * 1024 * 1024, calls: 200, ms: 2_000 } as const;

/** Progress updates at most this often. */
const PROGRESS_MS = 250;

export interface RedisKeysExportDeps {
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  connections: Pick<RedisConnections, 'lease'>;
  now?: () => number;
  /** The rename of the whole part file; a test makes a Stop come during it. */
  rename?: (from: string, to: string) => Promise<void>;
  /** The removal of a part file, true when it is gone (`removePartialFile`); a test fails it. */
  removePart?: (filePath: string, operationId: string) => Promise<boolean>;
  /** The bound of the keys seen, `RD_EXPORT.seenKeyBytes` when absent; a test makes it small. */
  seenKeyBytes?: number;
}

/** The toast of a part file a stopped or failed export could not remove. */
export const partNotRemovedText = (filePath: string) =>
  `Monghoul could not delete the unfinished export file ${filePath}. Delete it yourself.`;

export interface RedisKeysExportInput {
  profile: RedisRunProfile;
  database: number;
  /** The `MATCH` pattern; `*` or empty matches every key. */
  pattern: string;
  /** The `TYPE` filter; none exports every type. */
  type?: string;
  /** At most this many keys; none is `RD_EXPORT.maxKeys`. */
  maxKeys?: number;
  operationId: string;
  filePath: string;
  source: 'sidebar' | 'tab';
}

/** The export's title and toast: "Export keys of db3 to JSON lines". */
const exportKeysTitle = (database: number) => `Export keys of db${database} to JSON lines`;

/**
 * An error's text with Redis's echo of the arguments cut off, then the profile's passwords and
 * the pattern hidden. A pattern can hold a token, and a syntax error echoes it.
 */
export function scrubRedisExportError(text: string, secrets: readonly string[]): string {
  return hideSecrets(withoutEchoedArgs(text), secrets);
}

/** The secrets of an export: the passwords, and a pattern that is more than a wildcard. */
function secretsOf(input: RedisKeysExportInput): string[] {
  const { password, sshPassword } = input.profile.target;
  const pattern = input.pattern === '*' || input.pattern === '' ? undefined : input.pattern;
  return [password, sshPassword, pattern].filter(
    (secret): secret is string => typeof secret === 'string' && secret.length > 0
  );
}

/** The error the operation reports: a stop and a kept part file as they are, else scrubbed. */
function reportedError(error: unknown, secrets: readonly string[], signal: AbortSignal): unknown {
  if (error instanceof PartKeptError || signal.aborted) return error;
  const text = error instanceof Error ? error.message : String(error);
  const scrubbed = new Error(scrubRedisExportError(text, secrets));
  // The code stays for a log row that keeps no server words; the cause is dropped.
  if (error instanceof RedisServerError) scrubbed.name = error.prefix;
  if (error instanceof RedisConnectionError)
    scrubbed.name = `CONNECTION_${error.failure.toUpperCase()}`;
  return scrubbed;
}

/** One connection of the profile's pool for the export, and a new one after a reply over the bound. */
class ExportLease {
  #lease: RedisLease | undefined;
  readonly #open: () => Promise<RedisLease>;

  constructor(open: () => Promise<RedisLease>) {
    this.#open = open;
  }

  async start(): Promise<RedisLease> {
    this.#lease = await this.#open();
    return this.#lease;
  }

  /** The commands on the connection. A reply over the reader's bound closes it: a new one opens. */
  readonly send: ExportSend = async (commands) => {
    const lease = this.#lease ?? (await this.start());
    try {
      return await lease.connection.pipeline(commands as RedisArgument[][]);
    } catch (error) {
      if (error instanceof RedisConnectionError && error.failure === 'limit') {
        lease.release();
        this.#lease = undefined;
      }
      throw error;
    }
  };

  release(): void {
    this.#lease?.release();
    this.#lease = undefined;
  }
}

/**
 * What a key seen costs the bound of the keys seen: the set holds its name as base64, and each
 * entry costs memory of its own, so millions of short keys are bounded too.
 */
export const seenCostOf = (base64: string): number => base64.length + RD_EXPORT.seenEntryBytes;

interface KeysWritten {
  summary: RedisExportSummary;
  /** At the key limit, the extra scan found no other key and did not reach cursor 0. */
  moreMayMatch?: true;
}

/**
 * Whether a key the export did not see matches after `cursor`: one scan action, with no read of a
 * value. `none` only when the scan reached cursor `0` with no new key; `unknown` when it found no
 * new key before its bound.
 */
async function moreKeysMatch(
  send: ExportSend,
  input: RedisKeysExportInput,
  cursor: string,
  seen: ReadonlySet<string>,
  signal: AbortSignal,
  now: () => number
): Promise<'found' | 'none' | 'unknown'> {
  const page = await runRedisScan({
    read: (_database, commands) => send(commands),
    database: input.database,
    pattern: input.pattern,
    ...(input.type ? { type: input.type } : {}),
    cursor,
    count: input.profile.target.config.scanCount,
    stop: signal,
    bounds: SCAN_BOUNDS,
    now
  });
  signal.throwIfAborted();
  if (page.keys.some((key) => !seen.has(key))) return 'found';
  return page.cursor === '0' ? 'none' : 'unknown';
}

async function writeKeys(
  deps: RedisKeysExportDeps,
  input: RedisKeysExportInput,
  context: FeatureContext,
  onKeys: (keys: number) => void
): Promise<KeysWritten> {
  const now = deps.now ?? Date.now;
  const { profile, database, operationId, signal } = { ...input, signal: context.signal };
  const deadlineAt = now() + RD_EXPORT.ms;
  const maxKeys = Math.min(input.maxKeys ?? RD_EXPORT.maxKeys, RD_EXPORT.maxKeys);
  const lease = new ExportLease(() =>
    deps.connections.lease(profile.target, {
      signal,
      operationId,
      database,
      // The export ends itself at its deadline with a whole file; this is the last guard.
      deadlineAt: deadlineAt + 60_000
    })
  );
  context.registerResourceCleanup(() => lease.release());
  const first = await lease.start();
  const part = partPathOf(input.filePath, operationId);
  const stream = createWriteStream(part);
  const closed = new Promise<void>((resolve, reject) => {
    stream.on('close', () => resolve());
    stream.on('error', reject);
  });
  // A failure path never awaits the close: its rejection is dropped there, not left unhandled.
  closed.catch(() => {});
  const write = (line: string) => writeChunk(stream, `${line}\n`, signal);
  const skipped = noSkips();
  let keys = 0;
  let ended: RedisExportEnd = 'complete';
  let moreMayMatch = false;
  try {
    await write(
      headerLineOf({
        monghoulRedisKeys: REDIS_KEYS_EXPORT_VERSION,
        server: first.connection.hello['server'] === 'valkey' ? 'valkey' : 'redis',
        serverVersion: first.connection.hello['version'] ?? '',
        database,
        exportedAt: new Date(now()).toISOString(),
        pattern: input.pattern === '' ? null : input.pattern,
        // The JSON module's TYPE word is the file's `json`, as each key line says.
        type: input.type === undefined ? null : input.type === 'ReJSON-RL' ? 'json' : input.type
      })
    );
    const seen = new Set<string>();
    let seenBytes = 0;
    const seenLimit = deps.seenKeyBytes ?? RD_EXPORT.seenKeyBytes;
    let cursor = '0';
    scan: for (;;) {
      if (now() >= deadlineAt) {
        ended = 'time';
        break;
      }
      const page = await runRedisScan({
        read: (_database, commands) => lease.send(commands),
        database,
        pattern: input.pattern,
        ...(input.type ? { type: input.type } : {}),
        cursor,
        count: profile.target.config.scanCount,
        stop: signal,
        bounds: SCAN_BOUNDS,
        now
      });
      signal.throwIfAborted();
      cursor = page.cursor;
      // A key a later action sends again is read once. Each new key is checked against the
      // bound of the keys seen before it goes in, so the set never passes it, also on the last
      // page; the keys that do not fit are not read.
      const fresh: string[] = [];
      let full = false;
      for (const key of page.keys) {
        if (seen.has(key)) continue;
        const cost = seenCostOf(key);
        if (seenBytes + cost > seenLimit) {
          full = true;
          break;
        }
        seen.add(key);
        seenBytes += cost;
        fresh.push(key);
      }
      for (let at = 0; at < fresh.length; at += RD_EXPORT.facts) {
        const facts = await readExportFacts(lease.send, fresh.slice(at, at + RD_EXPORT.facts));
        for (const fact of facts) {
          if (keys >= maxKeys) {
            ended = 'keyLimit';
            break scan;
          }
          if (now() >= deadlineAt) {
            ended = 'time';
            break scan;
          }
          if (fact.state === 'gone' || fact.state === 'denied') {
            skipped[fact.state]++;
            continue;
          }
          if (fact.state === 'error' || fact.type === undefined || fact.pttl === undefined) {
            throw new Error(fact.error ?? 'The Redis server sent no answer for a key.');
          }
          const keyBytes = Buffer.from(fact.key, 'base64');
          let read: Awaited<ReturnType<typeof readExportKey>>;
          try {
            // The deadline reaches inside a key's walk: a long key never runs past it.
            read = await readExportKey(
              lease.send,
              keyBytes,
              fact.type,
              { ...RD_EXPORT, deadlineAt, now },
              signal
            );
          } catch (error) {
            if (!(error instanceof ExportDeadline)) throw error;
            ended = 'time';
            break scan;
          }
          if (read.kind === 'skipped') {
            skipped[read.why]++;
            continue;
          }
          await write(keyLineOf(keyBytes, read.type, fact.pttl, read.value));
          keys++;
          onKeys(keys);
        }
      }
      if (full) {
        ended = 'seenLimit';
        break;
      }
      if (cursor === '0') break;
      if (keys >= maxKeys) {
        // The last key written may be the last match: one more scan action says whether another
        // key matches before the file says the limit stopped it.
        const more = await moreKeysMatch(lease.send, input, cursor, seen, signal, now);
        if (more === 'none') break;
        ended = 'keyLimit';
        moreMayMatch = more === 'unknown';
        break;
      }
    }
    const summary: RedisExportSummary = { keys, skipped, ended };
    await write(summaryLineOf({ keys, skipped, ended }));
    stream.end();
    await closed;
    // A stop after the last line still ends the export: the file never takes the name.
    signal.throwIfAborted();
    // The commit point: from here no Stop, Cancel or disconnect ends the
    // export. A Stop that removed the file after the rename removed the old file too, and the
    // export said it was cancelled. A failed rename keeps the part file and says where.
    deps.operationsModel.setStopOnRequestOnly(operationId);
    deps.operationsModel.setNotCancellable(operationId);
    try {
      await (deps.rename ?? movePart)(part, input.filePath);
    } catch (error) {
      throw new PartKeptError(part, error);
    }
    return { summary, ...(moreMayMatch ? { moreMayMatch: true as const } : {}) };
  } catch (error) {
    stream.on('error', () => {});
    stream.destroy();
    throw error;
  }
}

/** Why the export ended early, in the end toast's words, or ''. */
function earlyText(ended: RedisExportEnd, maxKeys: number, moreMayMatch: boolean): string {
  if (ended === 'keyLimit') {
    // The extra scan found no other key and did not reach the end of the scan.
    const maybe = moreMayMatch ? ' More keys may match.' : '';
    return ` It stopped at the limit of ${maxKeys.toLocaleString('en-US')} ${maxKeys === 1 ? 'key' : 'keys'}.${maybe}`;
  }
  // The keys seen are held to find a key SCAN sends twice.
  if (ended === 'seenLimit') return ' It stopped at the memory limit for the key names it holds.';
  if (ended === 'time') return ' It stopped at the time limit of 4 hours.';
  return '';
}

/**
 * The end toast: what was written, what was skipped, why it ended early.
 * `maxKeys` is the user's Max keys, else the export's own limit; `moreMayMatch` says that the
 * scan after the limit was not conclusive.
 */
export function endText(
  database: number,
  summary: RedisExportSummary,
  fileName: string,
  type?: string,
  maxKeys: number = RD_EXPORT.maxKeys,
  moreMayMatch = false
): string {
  const skipped = exportSkipText(summary.skipped);
  const after = skipped ? ` ${skipped}` : '';
  // No key at all: it matched nothing. Keys that matched and were left out say so.
  if (summary.keys === 0 && summary.ended === 'complete' && !skipped) {
    return type
      ? `No key of type ${type} matched the pattern. The file holds no keys.`
      : 'No key matched the pattern. The file holds no keys.';
  }
  const count = `${summary.keys.toLocaleString('en-US')} ${summary.keys === 1 ? 'key' : 'keys'}`;
  return `Exported ${count} from db${database} to ${fileName}.${earlyText(summary.ended, maxKeys, moreMayMatch)}${after}`;
}

/** Starts the export and answers at once; the operation runs on. */
export function startRedisKeysExport(deps: RedisKeysExportDeps, input: RedisKeysExportInput): void {
  const { operationsModel } = deps;
  const { profile, database, operationId, filePath } = input;
  const facts = transferFacts({ format: 'jsonl', path: filePath });
  const secrets = secretsOf(input);
  const title = exportKeysTitle(database);
  let written = 0;
  let failed = 0;
  let finalSummary: RedisExportSummary | undefined;
  let lastProgress = 0;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'export',
      title,
      connectionId: profile.id,
      configRevision: profile.target.revision,
      progressDescription: 'Starting export…',
      determinate: input.maxKeys !== undefined,
      quiet: false,
      onSuccess: [{ type: 'toast:show', payload: { message: title, level: 'success' } }],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: 'redis',
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: input.source,
          connectionId: profile.id,
          // No key, pattern or value in the row.
          target: {
            kind: 'saved',
            version: 1,
            profileId: profile.id,
            configRevision: profile.target.revision,
            label: profile.name
          }
        },
        finish: ({ status, error }) =>
          status === 'completed'
            ? {
                counts: { returned: String(written) },
                transfer: { ...facts, ...(failed > 0 ? { failed: String(failed) } : {}) }
              }
            : status === 'cancelled'
              ? { transfer: facts }
              : profile.storeResultDocs === 'off'
                ? {
                    // A profile that keeps no result data keeps no server words in the log.
                    error: {
                      code: 'OPERATION_FAILED',
                      message: `The export of keys failed (${
                        error instanceof Error && error.name !== 'Error'
                          ? error.name
                          : 'OPERATION_FAILED'
                      }).`
                    }
                  }
                : {}
      },
      // A stopped or failed export removes its part file; a whole one that kept it says where.
      log: async ({ status, durationMs, error }) => {
        if (status === 'completed') {
          getTelemetry().track(
            TelemetryEvents.EXPORT_COMPLETED,
            redisKeysExportPayload(
              finalSummary ?? { keys: written, skipped: noSkips(), ended: 'complete' },
              durationMs
            )
          );
          return;
        }
        if (!(error instanceof PartKeptError)) {
          const part = partPathOf(filePath, operationId);
          // A part file that stays is named to the user, not only in the app log.
          if (!(await (deps.removePart ?? removePartialFile)(part, operationId))) {
            broadcastEvent({
              type: 'toast:show',
              payload: { message: partNotRemovedText(part), level: 'error' }
            });
          }
        }
        if (status === 'failed') {
          logger.error({ operationId, error: serializeError(error) }, 'Redis keys export failed');
        }
      }
    },
    async (context) => {
      try {
        const { summary, moreMayMatch } = await writeKeys(deps, input, context, (keys) => {
          written = keys;
          const at = (deps.now ?? Date.now)();
          if (at - lastProgress < PROGRESS_MS) return;
          lastProgress = at;
          operationsModel.updateProgress(
            operationId,
            input.maxKeys === undefined
              ? null
              : Math.min(99, Math.floor((keys * 100) / input.maxKeys)),
            `Exported ${keys.toLocaleString('en-US')} ${keys === 1 ? 'key' : 'keys'}`
          );
        });
        written = summary.keys;
        finalSummary = summary;
        failed =
          summary.skipped.gone +
          summary.skipped.changed +
          summary.skipped.denied +
          summary.skipped.tooLarge;
        const message = endText(
          database,
          summary,
          basename(filePath),
          input.type,
          input.maxKeys ?? RD_EXPORT.maxKeys,
          moreMayMatch === true
        );
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message,
              level:
                summary.ended === 'complete' && failed === 0 && summary.keys > 0
                  ? 'success'
                  : 'info'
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
