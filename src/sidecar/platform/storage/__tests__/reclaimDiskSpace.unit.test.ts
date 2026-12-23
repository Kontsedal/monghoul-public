import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoreProgress } from '@sidecar/platform/hostLines';
import { logger } from '@sidecar/platform/logger';
import { reclaimDiskSpace, WAL_SIZE_LIMIT_BYTES } from '@sidecar/platform/storage/reclaimDiskSpace';

/**
 * The startup hygiene pass, in-process. The `vacuum` line must come before the `VACUUM`, which can
 * take minutes on a large file, so the renderer keeps waiting through it.
 * `src/sidecar/platform/storage/__tests__/storageHygiene.unit.test.ts` checks the pass through the real `AppDatabase`.
 */

const dirs: string[] = [];
const open: Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close(false);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A store whose file holds `freeMiB` of free pages after a drop. */
function storeWithFreePages(freeMiB: number): { sqlite: Database; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'reclaim-'));
  dirs.push(dir);
  const path = join(dir, 'store.db');
  const sqlite = new Database(path);
  open.push(sqlite);
  sqlite.exec('CREATE TABLE kept (id INTEGER PRIMARY KEY)');
  sqlite.exec('CREATE TABLE filler (blob BLOB)');
  sqlite.exec(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${freeMiB}) ` +
      'INSERT INTO filler SELECT zeroblob(1048576) FROM n'
  );
  sqlite.exec('DROP TABLE filler');
  return { sqlite, path };
}

const freePages = (sqlite: Database) =>
  (sqlite.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;

describe('reclaimDiskSpace', () => {
  it('reports the vacuum before it runs, while the free pages are still there', () => {
    const { sqlite, path } = storeWithFreePages(72);
    const reported: { progress: StoreProgress; freePages: number }[] = [];

    reclaimDiskSpace(sqlite, path, (progress) =>
      reported.push({ progress, freePages: freePages(sqlite) })
    );

    expect(reported).toHaveLength(1);
    expect(reported[0]?.progress).toEqual({ phase: 'vacuum', stage: null, backupFile: null });
    expect(reported[0]?.freePages).toBeGreaterThan(0);
    expect(freePages(sqlite)).toBe(0);
  });

  it('reports nothing and runs no vacuum below 64 MiB of free pages', () => {
    const { sqlite, path } = storeWithFreePages(8);
    const reported: StoreProgress[] = [];

    reclaimDiskSpace(sqlite, path, (progress) => reported.push(progress));

    expect(reported).toEqual([]);
    expect(freePages(sqlite)).toBeGreaterThan(0);
  });

  it('truncates a write-ahead log over the limit, and reports no vacuum for it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reclaim-'));
    dirs.push(dir);
    const path = join(dir, 'store.db');
    const sqlite = new Database(path);
    open.push(sqlite);
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    sqlite.exec('CREATE TABLE filler (blob BLOB)');
    sqlite.exec(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20) ' +
        'INSERT INTO filler SELECT zeroblob(1048576) FROM n'
    );
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(WAL_SIZE_LIMIT_BYTES);
    const reported: StoreProgress[] = [];

    reclaimDiskSpace(sqlite, path, (progress) => reported.push(progress));

    expect(statSync(`${path}-wal`).size).toBe(0);
    expect(reported).toEqual([]);
  });

  it('leaves an empty file alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reclaim-'));
    dirs.push(dir);
    const path = join(dir, 'empty.db');
    const sqlite = new Database(path);
    open.push(sqlite);
    const reported: StoreProgress[] = [];

    reclaimDiskSpace(sqlite, path, (progress) => reported.push(progress));

    expect(reported).toEqual([]);
  });

  it('never stops startup: a failure is logged and the pass ends', () => {
    const { sqlite, path } = storeWithFreePages(72);
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const failing = (() => {
      throw new Error('the report failed');
    }) as (progress: StoreProgress) => void;

    expect(() => reclaimDiskSpace(sqlite, path, failing)).not.toThrow();

    expect(warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      'Could not reclaim database disk space — continuing'
    );
    warn.mockRestore();
  });
});
