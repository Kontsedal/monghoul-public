import type { Database } from 'bun:sqlite';
import { withOwnerOnlyUmask } from '../filePermissions';

/**
 * Copies the open store to `path` with `VACUUM INTO`. SQLite creates the file, owner-only from
 * its first byte, so `path` must not exist.
 *
 * A caller must not create an empty file first: SQLite 3.54.0, which macOS 27 ships and Bun uses
 * on macOS, refuses any existing file with "output file already exists", even an empty one.
 */
export function vacuumInto(sqlite: Database, path: string): void {
  withOwnerOnlyUmask(() => sqlite.query('VACUUM INTO ?').run(path));
}
