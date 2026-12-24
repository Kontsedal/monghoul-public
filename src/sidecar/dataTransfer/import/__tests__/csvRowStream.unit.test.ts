import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCSVRowStream } from '@sidecar/dataTransfer/import/csvRowStream';
import { parseCSVRow } from '@sidecar/dataTransfer/import/importTypeCoercion';

/**
 * `openCSVRowStream`: the streaming CSV read both import paths use. A file is never held whole,
 * so a 500 MB CSV does not sit in memory before the first document reaches MongoDB.
 *
 * Two things are asserted that a sync parser could not be asked for: rows arrive before the file
 * is exhausted, and `fraction()` gives a progress read that needs no row count. A streaming
 * parser cannot know the row total without reading the file twice.
 */

const dirs: string[] = [];

function writeCSV(contents: string, name = 'data.csv'): string {
  const dir = mkdtempSync(join(tmpdir(), 'monghoul-csv-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, contents, 'utf-8');
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});

async function collect(path: string, options?: Parameters<typeof openCSVRowStream>[1]) {
  const stream = await openCSVRowStream(path, options);
  const rows: unknown[] = [];
  try {
    for await (const row of stream.rows) rows.push(row);
  } finally {
    stream.close();
  }
  return rows;
}

describe('openCSVRowStream', () => {
  it('yields one record per row, keyed by the header', async () => {
    const path = writeCSV('name,age\nada,36\ngrace,45\n');

    expect(await collect(path)).toEqual([
      { name: 'ada', age: '36' },
      { name: 'grace', age: '45' }
    ]);
  });

  it('applies the shared parse options — header and delimiter, with every cell as its text', async () => {
    const semicolons = writeCSV('name;age\nada;36\n');
    expect(await collect(semicolons, { csvDelimiter: ';' })).toEqual([{ name: 'ada', age: '36' }]);

    const headerless = writeCSV('ada,36\ngrace,45\n');
    expect(await collect(headerless, { csvHasHeader: false })).toEqual([
      ['ada', '36'],
      ['grace', '45']
    ]);
  });

  it('tolerates a ragged row, as the shared options ask it to', async () => {
    const path = writeCSV('a,b\n1,2,3\n4\n');
    expect(await collect(path)).toHaveLength(2);
  });

  it('skips empty lines rather than yielding blank records', async () => {
    const path = writeCSV('a\n1\n\n\n2\n');
    expect(await collect(path)).toEqual([{ a: '1' }, { a: '2' }]);
  });

  it('yields an empty file as no rows, and reports it complete', async () => {
    const path = writeCSV('');
    const stream = await openCSVRowStream(path);
    const rows: unknown[] = [];
    for await (const row of stream.rows) rows.push(row);
    stream.close();

    expect(rows).toEqual([]);
    // Not a divide-by-zero and not 0%: an empty file is done.
    expect(stream.fraction()).toBe(1);
    expect(stream.totalBytes).toBe(0);
  });

  it('reaches every row of a file far larger than one read buffer', async () => {
    // 20,000 rows is several megabytes and many stream chunks.
    const rows = Array.from({ length: 20_000 }, (_, i) => `row-${i},${i}`).join('\n');
    const path = writeCSV(`name,n\n${rows}\n`);

    const collected = await collect(path);

    expect(collected).toHaveLength(20_000);
    expect(collected[0]).toEqual({ name: 'row-0', n: '0' });
    expect(collected.at(-1)).toEqual({ name: 'row-19999', n: '19999' });
  });

  it('delivers rows before the whole file has been read', async () => {
    // The operational meaning of "streaming": a consumer sees documents while bytes are still
    // arriving.
    const rows = Array.from({ length: 50_000 }, (_, i) => `row-${i},${i}`).join('\n');
    const path = writeCSV(`name,n\n${rows}\n`);

    const stream = await openCSVRowStream(path);
    let seen = 0;
    let fractionAtFirstRow = 1;
    try {
      for await (const _row of stream.rows) {
        if (seen === 0) fractionAtFirstRow = stream.fraction();
        seen += 1;
        if (seen >= 10) break;
      }
    } finally {
      stream.close();
    }

    expect(seen).toBe(10);
    // The read stream buffers, so `fraction` is ahead of the rows consumed, but nowhere near the
    // whole multi-megabyte file.
    expect(fractionAtFirstRow).toBeLessThan(0.5);
  });

  it('reports a fraction that climbs to 1 and never overshoots', async () => {
    const rows = Array.from({ length: 5_000 }, (_, i) => `row-${i},${i}`).join('\n');
    const path = writeCSV(`name,n\n${rows}\n`);

    const stream = await openCSVRowStream(path);
    const readings: number[] = [];
    for await (const _row of stream.rows) readings.push(stream.fraction());
    stream.close();

    expect(readings[0]).toBeGreaterThan(0);
    expect(readings.at(-1)).toBe(1);
    // Monotonic: a progress bar that goes backwards is a bug of its own.
    for (let i = 1; i < readings.length; i++) {
      expect(readings[i]!).toBeGreaterThanOrEqual(readings[i - 1]!);
    }
    expect(Math.max(...readings)).toBeLessThanOrEqual(1);
  });

  it('can be closed twice, which is what a finally plus an early break does', async () => {
    const path = writeCSV('a\n1\n2\n');
    const stream = await openCSVRowStream(path);
    for await (const _row of stream.rows) break;

    expect(() => {
      stream.close();
      stream.close();
    }).not.toThrow();
  });

  it('feeds parseCSVRow the same shape the sync parser did', async () => {
    const path = writeCSV('name,active,when\nada,true,2026-08-01\n');
    const [record] = await collect(path);

    // The stream hands over text only, and `parseCSVRow` makes the boolean and the Date.
    expect(record).toEqual({ name: 'ada', active: 'true', when: '2026-08-01' });
    expect(parseCSVRow(record as Record<string, unknown>)).toEqual({
      name: 'ada',
      active: true,
      when: new Date('2026-08-01')
    });
  });
});
