import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  openJsonValueStream,
  scanJsonValues,
  sniffShape
} from '@sidecar/dataTransfer/import/jsonValueStream';
import { rejection } from '@tests/helpers/rejection';

/**
 * `openJsonValueStream`: the streaming JSON read both import paths use.
 *
 * `EJSON.parse` takes a whole string, and V8 cannot hold a string over 500 MB. The scanner here
 * finds where each top-level value starts and ends and hands it over as text, so `EJSON.parse`
 * still reads one document at a time, which keeps Extended JSON working unchanged.
 *
 * The cases that matter are the ones a depth counter alone gets wrong (a brace inside a string,
 * an escaped quote, a value straddling a chunk boundary) and the sniff. The sniff has to answer
 * before the first document is yielded: deciding mid-file would mean falling back after
 * documents were already inserted.
 */

const dirs: string[] = [];

function writeFixture(name: string, contents: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'monghoul-json-stream-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Feed the scanner a text in fixed-size pieces, to exercise the chunk-boundary carry. */
async function* inChunks(text: string, size: number): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const value of iterable) out.push(value);
  return out;
}

describe('sniffShape', () => {
  it('recognises an array of objects', () => {
    expect(sniffShape('[{"a":1}]')).toBe('array');
    expect(sniffShape('  \n\t [ \n {"a":1}]')).toBe('array');
    expect(sniffShape('[]')).toBe('array');
    expect(sniffShape('[[1,2]]')).toBe('array');
  });

  it('recognises a sequence of objects', () => {
    expect(sniffShape('{"a":1}\n{"a":2}')).toBe('sequence');
    expect(sniffShape('\n\n{"a":1}')).toBe('sequence');
  });

  it('refuses to guess at shapes the scanner has no rules for', () => {
    // A top-level scalar and an array of scalars both need value-termination rules the scanner
    // deliberately does not have. They fall back to the resident read.
    expect(sniffShape('[1, 2, 3]')).toBe('unstreamable');
    expect(sniffShape('"just a string"')).toBe('unstreamable');
    expect(sniffShape('42')).toBe('unstreamable');
  });

  it('asks for more text rather than deciding on whitespace alone', () => {
    expect(sniffShape('   ')).toBe('undecided');
    expect(sniffShape('[   ')).toBe('undecided');
  });
});

describe('scanJsonValues — the cases a depth counter alone gets wrong', () => {
  it('does not treat a brace inside a string as structure', async () => {
    const text = '[{"note":"}{[]"},{"note":"ok"}]';
    expect(await collect(scanJsonValues(inChunks(text, 1000), 'array'))).toEqual([
      '{"note":"}{[]"}',
      '{"note":"ok"}'
    ]);
  });

  it('does not treat an escaped quote as the end of a string', async () => {
    const text = String.raw`[{"note":"a \" } b"},{"n":2}]`;
    expect(await collect(scanJsonValues(inChunks(text, 1000), 'array'))).toEqual([
      String.raw`{"note":"a \" } b"}`,
      '{"n":2}'
    ]);
  });

  it('does not treat an escaped BACKSLASH as escaping the quote after it', async () => {
    // `"a\\"` ends the string: the backslash is escaped, so the quote is real. A scanner that
    // gets this wrong swallows the rest of the file into one string.
    const text = String.raw`[{"p":"a\\"},{"n":2}]`;
    expect(await collect(scanJsonValues(inChunks(text, 1000), 'array'))).toEqual([
      String.raw`{"p":"a\\"}`,
      '{"n":2}'
    ]);
  });

  it('carries a value across chunk boundaries, at every boundary', async () => {
    const text = '[{"a":1,"b":{"c":[1,2,3]}},{"d":"x}y"}]';
    const expected = ['{"a":1,"b":{"c":[1,2,3]}}', '{"d":"x}y"}'];
    // Every chunk size from 1 up: each one splits the input at different points, including
    // inside a string and between a backslash and the character it escapes.
    for (let size = 1; size <= text.length; size++) {
      expect(await collect(scanJsonValues(inChunks(text, size), 'array'))).toEqual(expected);
    }
  });

  it('reads a sequence of objects however they are separated', async () => {
    const compact = '{"a":1}\n{"a":2}\n{"a":3}\n';
    const pretty = '{\n  "a": 1\n}\n{\n  "a": 2\n}';
    expect(await collect(scanJsonValues(inChunks(compact, 4), 'sequence'))).toHaveLength(3);
    expect(await collect(scanJsonValues(inChunks(pretty, 4), 'sequence'))).toEqual([
      '{\n  "a": 1\n}',
      '{\n  "a": 2\n}'
    ]);
  });

  it('stops at the closing bracket and ignores what follows', async () => {
    const text = '[{"a":1}]  \n// trailing junk';
    expect(await collect(scanJsonValues(inChunks(text, 3), 'array'))).toEqual(['{"a":1}']);
  });

  it('throws on a value that never closes, rather than yielding a partial one', async () => {
    const error = await rejection(collect(scanJsonValues(inChunks('[{"a":1', 3), 'array')));
    expect(error.message).toContain('not closed');
  });
});

describe('openJsonValueStream', () => {
  it('streams an array of documents', async () => {
    const path = writeFixture('a.json', JSON.stringify([{ n: 1 }, { n: 2 }, { n: 3 }]));
    const stream = await openJsonValueStream(path);
    expect(stream).not.toBeNull();
    const values = await collect(stream!.values);
    expect(values.map((v) => JSON.parse(v).n)).toEqual([1, 2, 3]);
    stream!.close();
  });

  it('streams NDJSON', async () => {
    const path = writeFixture('a.ndjson', '{"n":1}\n{"n":2}\n');
    const stream = await openJsonValueStream(path);
    expect((await collect(stream!.values)).length).toBe(2);
    stream!.close();
  });

  it('streams a gzipped dump', async () => {
    const path = writeFixture('a.json.gz', gzipSync(Buffer.from('[{"n":1},{"n":2}]')));
    const stream = await openJsonValueStream(path);
    expect((await collect(stream!.values)).length).toBe(2);
    stream!.close();
  });

  it('handles multi-byte characters split across read chunks', async () => {
    // 100k of a 3-byte character, so the decoder is guaranteed to meet one straddling a chunk.
    const docs = Array.from({ length: 2000 }, (_, i) => ({ n: i, t: '日本語'.repeat(20) }));
    const path = writeFixture('utf8.json', JSON.stringify(docs));
    const stream = await openJsonValueStream(path);
    const values = await collect(stream!.values);
    expect(values).toHaveLength(2000);
    expect(JSON.parse(values[1999]!).t).toBe('日本語'.repeat(20));
    stream!.close();
  });

  it('reports progress as a fraction that ends at 1', async () => {
    const path = writeFixture(
      'p.json',
      JSON.stringify(Array.from({ length: 500 }, (_, n) => ({ n })))
    );
    const stream = await openJsonValueStream(path);
    await collect(stream!.values);
    expect(stream!.fraction()).toBe(1);
    stream!.close();
  });

  it('answers null for a shape it will not guess at, so the caller reads the file whole', async () => {
    expect(await openJsonValueStream(writeFixture('s.json', '[1, 2, 3]'))).toBeNull();
    expect(await openJsonValueStream(writeFixture('t.json', '"a string"'))).toBeNull();
    expect(await openJsonValueStream(writeFixture('e.json', '   '))).toBeNull();
  });
});
