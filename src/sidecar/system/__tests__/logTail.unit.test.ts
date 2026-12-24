import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLogTail } from '@sidecar/system/logTail';

/**
 * The Logs window pages the app log backwards from its end. A real file of a known size, so each
 * paging rule meets a file long enough to page through, whatever the machine's own log holds.
 */

const dir = mkdtempSync(join(tmpdir(), 'log-tail-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A file of `lines` numbered lines, each 10 bytes. */
function logOf(lines: number): string {
  const path = join(dir, `app-${lines}.log`);
  writeFileSync(
    path,
    Array.from({ length: lines }, (_, i) => `line ${String(i).padStart(4, '0')}\n`).join('')
  );
  return path;
}

describe('readLogTail', () => {
  it('reads the last maxBytes, from the end of the file', async () => {
    const tail = await readLogTail(logOf(500), 1024, 0);
    expect(tail).toMatchObject({ totalSize: 5000, readFrom: 3976 });
    expect(Buffer.byteLength(tail.content)).toBe(1024);
    expect(tail.content.endsWith('line 0499\n')).toBe(true);
  });

  it('walks backwards as the offset grows, and the slices meet with no gap', async () => {
    const path = logOf(500);
    const first = await readLogTail(path, 1024, 0);
    const second = await readLogTail(path, 1024, 1024);
    expect(second.readFrom).toBe(first.readFrom - 1024);
    expect(second.content + first.content).toBe((await Bun.file(path).text()).slice(2952));
  });

  it('reads a file shorter than maxBytes whole, from 0', async () => {
    const tail = await readLogTail(logOf(10), 2048, 0);
    expect(tail).toEqual({
      content: await Bun.file(logOf(10)).text(),
      totalSize: 100,
      readFrom: 0
    });
  });

  it('answers an empty slice past the start, and for a missing or empty file', async () => {
    expect(await readLogTail(logOf(10), 1024, 1_000_000)).toEqual({
      content: '',
      totalSize: 100,
      readFrom: 100
    });
    expect(await readLogTail(join(dir, 'none.log'), 1024, 0)).toEqual({
      content: '',
      totalSize: 0,
      readFrom: 0
    });
    expect(await readLogTail(logOf(0), 1024, 0)).toEqual({
      content: '',
      totalSize: 0,
      readFrom: 0
    });
  });
});
