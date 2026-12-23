import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The startup storage-hygiene pass in `AppDatabase`.
 *
 * A real install had a 205 MB `monghoul.db` holding 2.2 MB of rows (98.7% of its pages on the
 * freelist) beside a 104 MB `-wal` that never shrank. SQLite returns freelist pages only after a
 * VACUUM, and with `journal_size_limit` at its default of -1 a checkpoint resets the log in place
 * without truncating it. Both sides are pinned here, and so is the more common case: an ordinary
 * database is left alone, because a speculative VACUUM at startup would be worse.
 *
 * Every sqlite handle lives in a child process, even one that only reads a pragma. `AppDatabase`
 * is a singleton, and on Windows a `bun:sqlite` connection in the test process keeps the file
 * locked past `close()` while a prepared statement is outstanding, so the temp directory fails to
 * delete with EBUSY. A child process takes its handles with it.
 */

const dataDirs: string[] = [];

type PageStats = { pageCount: number; freelistCount: number; pageSize: number };

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'monghoul-storage-'));
  dataDirs.push(dir);
  return dir;
}

async function runChild(...args: string[]): Promise<void> {
  const proc = Bun.spawn(['bun', 'tests/helpers/store/storageHygieneChild.ts', ...args], {
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  // `abandon-wal` ends by SIGKILLing itself, so a non-zero exit is its success condition.
  if (exitCode !== 0 && args[0] !== 'abandon-wal') {
    throw new Error(`storageHygieneChild.ts ${args.join(' ')} exited ${exitCode}: ${stderr}`);
  }
}

async function pageStats(dataDir: string): Promise<PageStats> {
  await runChild('stats', dataDir);
  return JSON.parse(readFileSync(join(dataDir, 'stats.json'), 'utf8')) as PageStats;
}

function walBytes(dataDir: string): number {
  return statSync(join(dataDir, 'monghoul-v2.db-wal'), { throwIfNoEntry: false })?.size ?? 0;
}

afterEach(() => {
  for (const dir of dataDirs.splice(0)) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

describe('AppDatabase reclaims disk space at startup', () => {
  it('vacuums a database whose pages are overwhelmingly freelist', async () => {
    const dataDir = makeDataDir();
    await runChild('boot', dataDir);

    // 80 MB clears both gates: over the 64 MB absolute floor, and far over the 50% ratio.
    await runChild('bloat', dataDir, '80');
    const before = await pageStats(dataDir);
    expect(before.freelistCount * before.pageSize).toBeGreaterThan(64 * 1024 * 1024);

    await runChild('boot', dataDir);

    const after = await pageStats(dataDir);
    // Only a VACUUM hands pages back to the filesystem, so `page_count` is what has to fall.
    expect(after.pageCount).toBeLessThan(before.pageCount / 10);
    expect(after.freelistCount).toBe(0);
  }, 120_000);

  it('leaves an ordinary database alone — a startup does not rewrite it speculatively', async () => {
    const dataDir = makeDataDir();
    await runChild('boot', dataDir);

    // 4 MB of churn: mostly free, but nowhere near the 64 MB floor. Every real install is in this
    // state, and vacuuming it on every launch would be a regression.
    await runChild('bloat', dataDir, '4');
    const before = await pageStats(dataDir);
    expect(before.freelistCount).toBeGreaterThan(0);

    await runChild('boot', dataDir);

    const after = await pageStats(dataDir);
    expect(after.pageCount).toBeGreaterThanOrEqual(before.pageCount);
    expect(after.freelistCount).toBeGreaterThan(0);
  }, 120_000);

  it('truncates a write-ahead log left oversized by an unclean shutdown', async () => {
    const dataDir = makeDataDir();
    await runChild('boot', dataDir);

    await runChild('abandon-wal', dataDir, '24');
    expect(walBytes(dataDir)).toBeGreaterThan(16 * 1024 * 1024);

    await runChild('boot', dataDir);

    // `boot` also closes cleanly, which removes the log outright; the assertion is that the
    // 24 MB does not survive the pass, whether it ends at zero or at the limit.
    expect(walBytes(dataDir)).toBeLessThanOrEqual(16 * 1024 * 1024);
  }, 120_000);

  it('caps the write-ahead log so the high-water mark cannot become permanent', async () => {
    const dataDir = makeDataDir();
    await runChild('pragmas', dataDir);

    // Read off the app's own connection, because `journal_size_limit` is per-connection: a fresh
    // connection reports the -1 default however the app opened the file. -1 would let a checkpoint
    // reset the log in place and never shorten it.
    const pragmas = JSON.parse(readFileSync(join(dataDir, 'pragmas.json'), 'utf8')) as {
      journalMode: string;
      journalSizeLimit: number;
    };
    expect(pragmas.journalMode).toBe('wal');
    expect(pragmas.journalSizeLimit).toBe(16 * 1024 * 1024);
  }, 60_000);
});
