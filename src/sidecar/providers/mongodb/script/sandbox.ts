import { inspect } from 'node:util';
import type { QueryLogEntry } from '@shared/types';

/** Default maximum number of documents to materialize from a cursor */
export const DEFAULT_RESULT_CAP = 1000;

/** Cap for preview results (aggregation builder stage previews) */
export const PREVIEW_RESULT_CAP = 200;

/** Hard cap on the number of log entries captured per execution */
const MAX_LOGS_PER_EXECUTION = 500;

/**
 * Captured `console`, `print` and `printjson`; never the real console, whose stdout the shell
 * reads.
 */
export function createLogCapture(logs: QueryLogEntry[]) {
  const stringifyArg = (arg: unknown): string => {
    if (typeof arg === 'string') return arg;
    try {
      return inspect(arg, { depth: 3, colors: false, breakLength: 120 });
    } catch {
      return String(arg);
    }
  };
  const push = (level: QueryLogEntry['level'], args: unknown[]) => {
    if (logs.length < MAX_LOGS_PER_EXECUTION) {
      logs.push({ level, message: args.map(stringifyArg).join(' '), ts: Date.now() });
    } else if (logs.length === MAX_LOGS_PER_EXECUTION) {
      logs.push({
        level: 'warn',
        message: `(log buffer truncated at ${MAX_LOGS_PER_EXECUTION} entries)`,
        ts: Date.now()
      });
    }
  };
  const captureConsole = {
    log: (...args: unknown[]) => push('log', args),
    warn: (...args: unknown[]) => push('warn', args),
    error: (...args: unknown[]) => push('error', args),
    info: (...args: unknown[]) => push('info', args),
    debug: (...args: unknown[]) => push('debug', args)
  };
  return {
    console: captureConsole,
    print: (...args: unknown[]) => push('log', args),
    printjson: (obj: unknown) => push('log', [JSON.stringify(obj, null, 2)])
  };
}

/**
 * Read up to `cap + 1` documents to set `hasMore`, checking the abort signal between them. A stop
 * ends the read with the documents read so far, `hasMore` set and `stopped` set.
 */
export async function materializeCursor(
  cursor: { next: () => Promise<unknown>; close?: () => Promise<void> },
  cap: number,
  signal?: AbortSignal
): Promise<{ docs: unknown[]; hasMore: boolean; stopped?: true }> {
  const docs: unknown[] = [];
  const fetchLimit = cap + 1;
  const stoppedRead = async () => {
    if (cursor.close) await cursor.close().catch(() => {});
    return { docs: docs.slice(0, cap), hasMore: true, stopped: true as const };
  };

  while (docs.length < fetchLimit) {
    if (signal?.aborted) return stoppedRead();
    let doc: unknown;
    try {
      doc = await cursor.next();
    } catch (error) {
      if (signal?.aborted) return stoppedRead();
      throw error;
    }
    if (doc === null) break;
    docs.push(doc);
  }

  if (docs.length > cap) {
    docs.pop();
    if (cursor.close) {
      await cursor.close().catch(() => {});
    }
    return { docs, hasMore: true };
  }

  return { docs, hasMore: false };
}
