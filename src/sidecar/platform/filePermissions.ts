import { chmodSync, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Owner-only permissions on the app's files on Linux and macOS; Windows ACLs already restrict them.
 * Nothing here logs: the logger imports `paths.ts`, which calls this, so it would be a cycle.
 */

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function isPosix(): boolean {
  return process.platform !== 'win32';
}

/** What a caller knows about the directory it is asking to have restricted. */
export interface OwnershipProof {
  /**
   * A file only this app writes, or several: the presence of one is what an EXISTING directory
   * offers as proof.
   */
  marker?: string | readonly string[];
  /** This process created the directory just now, so there is nothing else it could be. */
  created?: boolean;
  /**
   * The path came out of `MONGHOUL_DATA_DIR` rather than the platform's own rules, so the marker
   * is not accepted as proof for it. See `isOwnedByApp`.
   */
  fromEnv?: boolean;
}

/** Store files that prove a data directory is the app's. Named here to avoid an import cycle. */
export const STORE_MARKERS = ['monghoul-v2.db', 'monghoul.db'] as const;

/** Follow symlinks, since `chmod` does and a lexical path would skip the ownership check. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Refuse to re-permission a directory that is not provably ours: `MONGHOUL_DATA_DIR` may point at a
 * shared one. A derived platform path is proven by a store marker; an env path only by this process
 * having created it. The Tauri host already chmods the shipped data directory.
 */
export function isOwnedByApp(dir: string, proof: OwnershipProof = {}): boolean {
  // The home directory is refused FIRST, ahead of the `created` short-circuit, so `created` cannot
  // bypass the refusal. `created` is only true for a directory that did not exist, and `$HOME`
  // always does, but a guard that depends on that coincidence is one refactor away from not being
  // a guard.
  if (realPath(dir) === realPath(homedir())) return false;
  if (proof.created === true) return true;
  if (proof.fromEnv === true) return false;
  if (proof.marker === undefined) return false;
  const markers = typeof proof.marker === 'string' ? [proof.marker] : proof.marker;
  return markers.some((marker) => existsSync(join(dir, marker)));
}

/** `declined` is the design working for an unproven directory, not a failure. */
export type RestrictResult = 'restricted' | 'declined' | 'unsupported' | 'failed';

/** Apply 0700 to a directory the app owns. Never throws. */
export function restrictDirectory(dir: string, proof: OwnershipProof = {}): RestrictResult {
  if (!isPosix()) return 'unsupported';
  if (!existsSync(dir)) return 'declined';
  if (!isOwnedByApp(dir, proof)) return 'declined';
  try {
    chmodSync(dir, DIR_MODE);
    return 'restricted';
  } catch {
    return 'failed';
  }
}

/** 0600 on the database and its `-wal` and `-shm` files, which can hold this session's secrets. */
export function restrictDatabaseFiles(dbPath: string): string[] {
  if (!isPosix()) return [];
  const failed: string[] = [];
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (!existsSync(file)) continue;
    try {
      chmodSync(file, FILE_MODE);
    } catch {
      failed.push(file);
    }
  }
  return failed;
}

/** Run `create` under umask 077, for files another library creates, such as `VACUUM INTO`. */
export function withOwnerOnlyUmask<T>(create: () => T): T {
  if (!isPosix()) return create();
  const previous = process.umask(0o077);
  try {
    return create();
  } finally {
    process.umask(previous);
  }
}

/**
 * Restrict the store's files and directory; returns the failed paths and whether the directory
 * was declined. Called after the database opens, since a first launch has no proof earlier.
 */
export function restrictDatabaseStore(
  dbPath: string,
  dataDir: string,
  opts: { fromEnv?: boolean; created?: boolean } = {}
): { failed: string[]; declined: string | null } {
  const failed = restrictDatabaseFiles(dbPath);
  const dir = restrictDirectory(dataDir, { marker: STORE_MARKERS, ...opts });
  if (dir === 'failed') failed.push(dataDir);
  return { failed, declined: dir === 'declined' ? dataDir : null };
}
