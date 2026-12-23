import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogFile, previousLogOf } from '@sidecar/platform/logFile';

let dir: string;
let path: string;
let log: LogFile | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-log-'));
  path = join(dir, 'app.log');
});

/** Ends the open file and waits until it is closed, since Windows keeps an open file. */
async function close() {
  const destination = log?.destination;
  log = undefined;
  if (!destination) return;
  const closed = new Promise((resolve) => destination.once('close', resolve));
  destination.end();
  await closed;
}

afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const linesOf = (file: string) => readFileSync(file, 'utf8').trim().split('\n');

describe('LogFile', () => {
  it('adds to the log of the last run while it is small', async () => {
    writeFileSync(path, 'old\n');
    log = new LogFile(path, 100);
    log.write('new\n');
    await close();
    expect(linesOf(path)).toEqual(['old', 'new']);
    expect(readdirSync(dir)).toEqual(['app.log']);
  });

  it('starts a new file when the last run left a full one', async () => {
    writeFileSync(path, `${'x'.repeat(100)}\n`);
    log = new LogFile(path, 100);
    log.write('new\n');
    await close();
    expect(linesOf(path)).toEqual(['new']);
    expect(linesOf(previousLogOf(path))).toEqual(['x'.repeat(100)]);
  });

  it('loses no line of the last two files while it fills them, and keeps no third file', async () => {
    log = new LogFile(path, 1000);
    const line = (n: number) => `line ${String(n).padStart(4, '0')}`;
    for (let n = 0; n < 1000; n++) {
      log.write(`${line(n)}\n`);
      if (n % 100 === 0) await Bun.sleep(1);
    }
    await close();
    await Bun.sleep(50);
    expect(readdirSync(dir).sort()).toEqual(['app.log', 'app.log.1']);
    const kept = [...linesOf(previousLogOf(path)), ...linesOf(path)];
    // Windows refuses the rename while the file before is still open, so a file can hold more than
    // its share in a burst. The lines have no gap, and the oldest are gone.
    expect(kept).toEqual(
      Array.from({ length: kept.length }, (_, n) => line(1000 - kept.length + n))
    );
    expect(kept.length).toBeLessThan(1000);
  });
});
