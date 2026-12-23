/**
 * Test Connection for a SQLite profile, and the creation of a new file. Each runs one disposable host process
 * (`sqliteHostProcess.ts`) that it kills, and whose end it waits for, before it answers. Nothing
 * here writes a profile row.
 * An abort of the caller's operation kills the host at once.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { getBundlePath } from '../../../platform/workerPaths';
import { SqliteHostFailure, SqliteHostProcess } from './sqliteHostProcess';
import type { SqliteOpenAnswer, SqliteOpenMode } from './sqliteHostProtocol';

/** What a test shows: the file's facts, or that a new file is made when the profile is saved. */
export type SqliteTestResponse =
  | {
      providerId: typeof SQLITE_PROVIDER_ID;
      newFile: false;
      sqliteVersion: string;
      pageSize: number;
      journalMode: string;
      fileBytes: number;
      connectionTimeMs: number;
    }
  | { providerId: typeof SQLITE_PROVIDER_ID; newFile: true };

/** SQLite's and the host's refusals of an open, in the user's words. Any other keeps its text. */
const OPEN_WORDS: Record<string, string> = {
  FILE_MISSING: 'The file does not exist. Choose the file again, or create a new one.',
  FILE_EXISTS: 'A file already exists there. Choose another name, or open that file.',
  SQLITE_NOTADB: 'This file is not a SQLite database.',
  SQLITE_CANTOPEN: 'The file cannot be opened. Check that it exists and that you may read it.',
  SQLITE_BUSY: 'Another program holds a lock on the file. Close it there, then try again.',
  SQLITE_PERM: 'You may not open this file.',
  SQLITE_READONLY: 'The file is read-only. Choose read-only access, or change the file.'
};

/** An open's failure as an Error with the user's words. Pure. */
export function sqliteOpenError(error: unknown): Error {
  if (error instanceof SqliteHostFailure) {
    const words = OPEN_WORDS[error.code] ?? OPEN_WORDS[error.code.split('_').slice(0, 2).join('_')];
    if (words) return new Error(words, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

/** Runs `body` with one host process, which it kills at the end and on `signal`'s abort. */
async function withHost<T>(
  signal: AbortSignal | undefined,
  body: (host: SqliteHostProcess) => Promise<T>,
  entry = getBundlePath()
): Promise<T> {
  const host = SqliteHostProcess.start(entry);
  const kill = () => host.kill();
  signal?.addEventListener('abort', kill, { once: true });
  try {
    return await body(host);
  } finally {
    signal?.removeEventListener('abort', kill);
    host.kill();
    // The kill only starts the end: the process holds the file until it exits. A move or a
    // delete of the file right after the answer would fail with EBUSY on Windows.
    await host.ended;
  }
}

/** Opens `path` read-only, as a profile of that mode would, and answers the file's facts. */
export async function testSqlite(
  path: string,
  busyTimeoutMs: number,
  signal?: AbortSignal
): Promise<SqliteTestResponse> {
  const started = performance.now();
  const opened = await withHost(signal, (host) =>
    host
      .request<SqliteOpenAnswer>({ op: 'open', path, mode: 'read-only', busyTimeoutMs })
      .catch((error: unknown) => {
        throw sqliteOpenError(error);
      })
  );
  return {
    providerId: SQLITE_PROVIDER_ID,
    newFile: false,
    sqliteVersion: opened.version,
    pageSize: opened.pageSize,
    journalMode: opened.journalMode,
    fileBytes: opened.fileBytes,
    connectionTimeMs: Math.round(performance.now() - started)
  };
}

/**
 * Opens `path` as the profile's save asks: `create` makes a new empty database and refuses a path
 * that exists; `read-only` and `read-write` check that the file is a database. Throws with the
 * user's words.
 */
export async function openSqliteFile(path: string, mode: SqliteOpenMode): Promise<void> {
  await withHost(undefined, async (host) => {
    await host.request({ op: 'open', path, mode, busyTimeoutMs: 1000 }).catch((error: unknown) => {
      throw sqliteOpenError(error);
    });
    // SQLite writes a new file's header at its first write: this one writes the 4 KiB header
    // page, so the new file is a database another program can open too.
    if (mode === 'create') {
      await host.request({ op: 'run', sql: 'PRAGMA user_version = 0', params: [] });
    }
  });
}
