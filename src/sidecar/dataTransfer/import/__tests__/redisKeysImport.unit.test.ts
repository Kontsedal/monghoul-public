import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noSkips } from '@shared/providers/redis/redisKeysExport';
import {
  noImportCounts,
  noImportLines,
  RD_IMPORT_LINE_BYTES
} from '@shared/providers/redis/redisKeysImport';
import {
  importEndText,
  importKeys,
  importStopText,
  type RedisImportSummary,
  type RedisKeysImportDeps,
  startRedisKeysImport
} from '@sidecar/dataTransfer/import/redisKeysImport';
import {
  checkImportFile,
  importFileLines,
  NOT_UTF8_TEXT,
  NOT_WHOLE_TEXT
} from '@sidecar/dataTransfer/import/redisKeysImportFile';
import { countExistingKeys } from '@sidecar/dataTransfer/import/redisKeysImportRouter';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  headerLineOf,
  keyLineOf,
  summaryLineOf
} from '@sidecar/providers/redis/transfer/redisKeysExportLines';
import { recordingOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';

/**
 * Import keys' reader and run on a fake connection: the lines over chunk ends, CRLF and the line
 * bound; a Stop between keys with the key in flight whole; a refused EXISTS that never counts as
 * absent; a lost connection that names its line; a stop reply with the count written.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rd-import-unit-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const enc = (text: string) => new TextEncoder().encode(text);
const HEADER = headerLineOf({
  monghoulRedisKeys: 1,
  server: 'redis',
  serverVersion: '8.0.0',
  database: 0,
  exportedAt: '2026-11-02T00:00:00.000Z',
  pattern: null,
  type: null
});
const SUMMARY = (keys: number) => summaryLineOf({ keys, skipped: noSkips(), ended: 'complete' });

function fileOf(lines: string[], name = 'keys.jsonl', eol = '\n'): string {
  const path = join(dir, name);
  writeFileSync(path, lines.join(eol) + eol);
  return path;
}

async function linesOf(path: string) {
  const out: string[] = [];
  for await (const read of importFileLines(path))
    out.push('bad' in read ? `<${read.bad} ${read.line}>` : read.text);
  return out;
}

describe('the reader', () => {
  it('CRLF, a last line with no newline, and blank lines', async () => {
    const path = join(dir, 'crlf.jsonl');
    writeFileSync(path, 'a\r\n\r\nb\r\nc');
    expect(await linesOf(path)).toEqual(['a', 'b', 'c']);
  });

  it('a line over the bound is skipped whole and counted', async () => {
    const path = join(dir, 'long.jsonl');
    writeFileSync(path, `a\n${'x'.repeat(RD_IMPORT_LINE_BYTES + 10)}\nb\n`);
    expect(await linesOf(path)).toEqual(['a', '<tooLong 2>', 'b']);
  });

  it('a line that is not UTF-8 is a bad line, also when its bad bytes sit at a chunk end', async () => {
    const path = join(dir, 'bytes.jsonl');
    const chunk = 64 * 1024;
    // Line 1 is cut inside the two bytes of é by the first chunk end, and reads whole. Line 2 ends
    // in the first two bytes of the three of €, cut by the second chunk end: it is a bad line.
    const first = Buffer.concat([Buffer.from('x'.repeat(chunk - 1)), Buffer.from('é\n')]);
    const second = Buffer.concat([
      Buffer.from('y'.repeat(2 * chunk - first.length - 1)),
      Buffer.from([0xe2, 0x82, 0x0a])
    ]);
    writeFileSync(
      path,
      Buffer.concat([first, second, Buffer.from([0x61, 0xff, 0x0a, 0x62, 0x0a])])
    );
    expect(await linesOf(path)).toEqual([`${'x'.repeat(chunk - 1)}é`, '<utf8 2>', '<utf8 3>', 'b']);
  });

  it('a BOM before the header goes, through the fatal decoder', async () => {
    const path = join(dir, 'bom.jsonl');
    writeFileSync(path, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\nb\n')]));
    expect(await linesOf(path)).toEqual(['a', 'b']);
  });

  it('a header over 4 KiB is still the header', async () => {
    const long = headerLineOf({
      monghoulRedisKeys: 1,
      server: 'redis',
      serverVersion: '8.0.0',
      database: 0,
      exportedAt: '2026-11-02T00:00:00.000Z',
      pattern: 'a'.repeat(4000).replace(/a/g, '"'),
      type: null
    });
    expect(long.length).toBeGreaterThan(4096);
    const check = await checkImportFile(fileOf([long, SUMMARY(0)]));
    expect('summary' in check).toBe(true);
  });

  it('a header or a summary that is not UTF-8 is refused, not counted as a key line', async () => {
    const bad = (line: string) => {
      const bytes = Buffer.from(line);
      bytes[bytes.indexOf('redis')] = 0xff;
      return bytes;
    };
    const header = join(dir, 'bad-header.jsonl');
    writeFileSync(header, Buffer.concat([bad(HEADER), Buffer.from(`\n${SUMMARY(0)}\n`)]));
    expect(await checkImportFile(header)).toEqual({ refusal: NOT_UTF8_TEXT });
    const summary = join(dir, 'bad-summary.jsonl');
    const last = Buffer.from(SUMMARY(0));
    last[last.indexOf('complete')] = 0xff;
    writeFileSync(summary, Buffer.concat([Buffer.from(`${HEADER}\n`), last, Buffer.from('\n')]));
    expect(await checkImportFile(summary)).toEqual({ refusal: NOT_UTF8_TEXT });
    // A BOM before the header is no fault.
    const bom = join(dir, 'bom-header.jsonl');
    writeFileSync(
      bom,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${HEADER}\n${SUMMARY(0)}\n`)])
    );
    expect('summary' in (await checkImportFile(bom))).toBe(true);
  });

  it('a summary whose key count or end is not what an export writes is no summary', async () => {
    const line = (summary: object) => JSON.stringify({ summary });
    const checked = (last: string) => checkImportFile(fileOf([HEADER, last]));
    expect(await checked(SUMMARY(3))).toMatchObject({ summary: { keys: 3, ended: 'complete' } });
    expect(await checked(line({ keys: '3', ended: 'complete' }))).toEqual({
      refusal: NOT_WHOLE_TEXT
    });
    expect(await checked(line({ keys: 3, ended: 'later' }))).toEqual({ refusal: NOT_WHOLE_TEXT });
    expect(await checked(line({ keys: -1, ended: 'time' }))).toEqual({ refusal: NOT_WHOLE_TEXT });
  });
});

const ok = (text = 'OK'): RedisReply => ({ kind: 'simple', bytes: enc(text) });

/** A fake lease: each pipeline answers by command name; `onExec` runs at each EXEC. */
function fakeDeps(
  options: {
    exists?: RedisReply;
    onPipeline?: (names: string[], call: number) => RedisReply[] | Error | undefined;
  } = {}
) {
  const sent: string[][] = [];
  let call = 0;
  const deps: RedisKeysImportDeps = {
    operationsModel: {} as never,
    operationLogsModel: {} as never,
    connections: {
      lease: async () =>
        ({
          connection: {
            pipeline: async (commands: Uint8Array[][]) => {
              const names = commands.map((args) => new TextDecoder().decode(args[0]));
              sent.push(names);
              const forced = options.onPipeline?.(names, ++call);
              if (forced instanceof Error) throw forced;
              if (forced) return forced;
              return names.map((name) =>
                name === 'EXISTS'
                  ? (options.exists ?? { kind: 'integer', text: '0' })
                  : name === 'EXEC'
                    ? { kind: 'array', items: names.slice(1, -1).map(() => ok()) }
                    : name === 'MULTI' || name === 'WATCH' || name === 'UNWATCH'
                      ? ok()
                      : ok('QUEUED')
              );
            }
          },
          release: () => {}
        }) as never
    }
  };
  return { deps, sent };
}

const keys = (n: number) =>
  Array.from({ length: n }, (_, i) => keyLineOf(enc(`k${i}`), 'string', '-1', { text: 'v' }));

function run(
  deps: RedisKeysImportDeps,
  path: string,
  mode: 'skip' | 'replace',
  signal = new AbortController().signal
) {
  return importKeys(
    deps,
    {
      profile: { id: 'p', target: {} } as never,
      database: 9,
      mode,
      operationId: 'op',
      filePath: path,
      size: 1,
      source: 'sidebar'
    },
    {
      operationId: 'op',
      signal,
      owner: { kind: 'user' },
      registerResourceCleanup: () => {}
    } as never,
    () => {}
  );
}

describe('the run', () => {
  it('a Stop ends between keys: the key in flight is whole, the next is not sent', async () => {
    const stop = new AbortController();
    const { deps, sent } = fakeDeps({
      onPipeline: (names) => {
        // The Stop comes while the first key's block is out.
        if (names.includes('EXEC')) stop.abort();
        return undefined;
      }
    });
    const summary = await run(
      deps,
      fileOf([HEADER, ...keys(3), SUMMARY(3)]),
      'replace',
      stop.signal
    );
    expect(summary).toMatchObject({ ended: 'stopped', counts: { written: 1 } });
    expect(sent.filter((names) => names.includes('EXEC'))).toHaveLength(1);
  });

  it('a key line that is not UTF-8 counts invalid, and the run goes on', async () => {
    const bad = Buffer.from(keyLineOf(enc('kX'), 'string', '-1', { text: 'v' }));
    bad[bad.indexOf('kX') + 1] = 0xff;
    const path = join(dir, 'bad.jsonl');
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from(`${HEADER}\n`),
        bad,
        Buffer.from(`\n${keys(1).join('\n')}\n${SUMMARY(2)}\n`)
      ])
    );
    const { deps } = fakeDeps();
    const summary = await run(deps, path, 'replace');
    expect(summary.counts).toMatchObject({ written: 1, invalid: 1 });
    expect(summary.lines.invalid).toEqual([{ line: 2, reason: 'utf8' }]);
  });

  it('skip mode: a refused EXISTS never counts as absent, and no block is sent', async () => {
    const { deps, sent } = fakeDeps({ exists: { kind: 'error', bytes: enc('NOPERM no read') } });
    const summary = await run(deps, fileOf([HEADER, ...keys(1), SUMMARY(1)]), 'skip');
    expect(summary.counts).toMatchObject({ written: 0, denied: 1 });
    expect(sent.flat()).not.toContain('MULTI');
    expect(sent.flat()).toContain('UNWATCH');
  });

  it('a lost connection names the line of the key in flight and the keys written', async () => {
    const { deps } = fakeDeps({
      onPipeline: (_names, call) =>
        call === 2 ? new RedisConnectionError('closed', 'socket closed') : undefined
    });
    const error = await rejection<RedisConnectionError>(
      run(deps, fileOf([HEADER, ...keys(3), SUMMARY(3)]), 'replace')
    );
    expect(error.message).toBe(
      'The connection was lost at line 3. The key on that line may be written in part. 1 key was written before it.'
    );
  });

  it('a stop reply ends the run with the line and the count written', async () => {
    const { deps } = fakeDeps({
      onPipeline: (names, call) =>
        call === 2
          ? [
              ok(),
              ...names.slice(1, -1).map(() => ok('QUEUED')),
              { kind: 'array', items: [{ kind: 'error', bytes: enc('OOM no memory') }] }
            ]
          : undefined
    });
    const error = await rejection<Error>(
      run(deps, fileOf([HEADER, ...keys(3), SUMMARY(3)]), 'replace')
    );
    expect(error.message).toBe(
      'The server stopped taking writes at line 3: OOM no memory 1 key was written before it.'
    );
  });
});

describe("replace's count", () => {
  it('a refused EXISTS is unknown, never absent; a bad line is not counted', async () => {
    const replies: RedisReply[] = [
      { kind: 'integer', text: '1' },
      { kind: 'error', bytes: enc('NOPERM no read') },
      { kind: 'integer', text: '0' }
    ];
    const sent: number[] = [];
    const count = await countExistingKeys(
      async (commands) => {
        sent.push(commands.length);
        return replies.slice(0, commands.length);
      },
      fileOf([HEADER, ...keys(3), 'not json', SUMMARY(4)]),
      0,
      () => 0
    );
    expect(count).toEqual({
      existing: 1,
      unknown: 1,
      refusal: 'NOPERM',
      checked: 3,
      counted: 'all'
    });
    expect(sent).toEqual([3]);
  });

  it('a count that stops early says how many keys it read', async () => {
    let at = 0;
    const count = await countExistingKeys(
      async (commands) => commands.map(() => ({ kind: 'integer', text: '1' }) as RedisReply),
      fileOf([HEADER, ...keys(3), SUMMARY(3)]),
      0,
      // The clock passes the 20 seconds at the third key line.
      () => (at++ >= 2 ? 30_000 : 0)
    );
    expect(count).toEqual({
      existing: 2,
      unknown: 0,
      refusal: null,
      checked: 2,
      counted: 'part'
    });
  });

  it('a file of exactly the bound counts whole; one more key stops the count', async () => {
    const exists = async (commands: unknown[][]) =>
      commands.map(() => ({ kind: 'integer', text: '0' }) as RedisReply);
    const whole = await countExistingKeys(
      exists,
      fileOf([HEADER, ...keys(3), SUMMARY(3)]),
      0,
      () => 0,
      3
    );
    expect(whole).toMatchObject({ checked: 3, counted: 'all' });
    const cut = await countExistingKeys(
      exists,
      fileOf([HEADER, ...keys(4), SUMMARY(4)]),
      0,
      () => 0,
      3
    );
    expect(cut).toMatchObject({ checked: 3, counted: 'part' });
  });
});

describe('the lines to fix and the end toast', () => {
  /** A block whose EXEC answers `error` for the key on pipeline call `call`. */
  const failAt = (call: number, error: string) =>
    fakeDeps({
      onPipeline: (names, at) =>
        at === call
          ? [
              ok(),
              ...names.slice(1, -1).map(() => ok('QUEUED')),
              { kind: 'array', items: [{ kind: 'error', bytes: enc(error) }] }
            ]
          : undefined
    });

  it('keeps the line of a key the server refused, and counts the key lines against the summary', async () => {
    const { deps } = failAt(1, 'NOPERM no write');
    const summary = await run(
      deps,
      fileOf([HEADER, ...keys(2), 'not json', SUMMARY(4)]),
      'replace'
    );
    expect(summary).toMatchObject({
      counts: { written: 1, denied: 1, invalid: 1 },
      lines: { denied: [{ line: 2, reason: 'NOPERM' }], invalid: [{ line: 4, reason: 'json' }] },
      keyLines: 3,
      fileKeys: 4
    });
  });

  it('keeps a failed key with its prefix, and a JSON key with no module', async () => {
    const failed = failAt(1, 'WRONGTYPE no');
    const one = await run(failed.deps, fileOf([HEADER, ...keys(1), SUMMARY(1)]), 'replace');
    expect(one.lines.failed).toEqual([{ line: 2, reason: 'WRONGTYPE' }]);
    const json = (name: string) => keyLineOf(enc(name), 'json', '-1', { text: '{"a":1}' });
    const module = failAt(1, "ERR unknown command 'JSON.SET'");
    const two = await run(
      module.deps,
      fileOf([HEADER, json('j1'), json('j2'), SUMMARY(2)]),
      'replace'
    );
    // The second JSON key is counted with no send, and keeps its line too.
    expect(two.lines.unsupported).toEqual([
      { line: 2, reason: 'module' },
      { line: 3, reason: 'module' }
    ]);
  });

  it('a summary whose keys is not a number is no count to compare', async () => {
    const { deps } = fakeDeps();
    const summary = await run(
      deps,
      fileOf([HEADER, ...keys(1), '{"summary":{"keys":"many","skipped":{},"ended":"complete"}}']),
      'replace'
    );
    expect(summary.fileKeys).toBeNull();
  });

  const summaryOf = (over: Partial<RedisImportSummary>): RedisImportSummary => ({
    counts: noImportCounts(),
    ended: 'complete',
    lines: noImportLines(),
    keyLines: 0,
    fileKeys: 0,
    ...over
  });

  it('names each fault once with its lines, a summary that does not match the file, and Scan again', () => {
    const counts = {
      ...noImportCounts(),
      written: 118,
      invalid: 2,
      denied: 2,
      unsupported: 1,
      failed: 1
    };
    expect(
      importEndText(
        9,
        'keys.jsonl',
        summaryOf({
          counts,
          lines: {
            invalid: [
              { line: 7, reason: 'utf8' },
              { line: 9, reason: 'json' }
            ],
            denied: [
              { line: 12, reason: 'NOPERM' },
              { line: 30, reason: 'NOPERM' }
            ],
            unsupported: [{ line: 31, reason: 'module' }],
            failed: [{ line: 40, reason: 'WRONGTYPE' }]
          },
          keyLines: 125,
          fileKeys: 124
        })
      )
    ).toBe(
      "Imported keys into db9 from keys.jsonl. 118 keys written. 2 lines were not valid: lines 7 (not UTF-8) and 9 (not JSON). 2 keys were not written, because the server refused them (NOPERM): lines 12 and 30. 1 key was not written, because it needs the JSON module: line 31. 1 key failed on the server, and may be written in part: line 40 (WRONGTYPE). The file's summary says 124 keys, but the file holds 125 key lines. Scan again to see the keys."
    );
  });

  it('says "the first 5" past five lines, and no Scan again when nothing was written', () => {
    const counts = { ...noImportCounts(), invalid: 7 };
    const invalid = [3, 4, 5, 6, 8].map((line) => ({ line, reason: 'json' }));
    expect(
      importEndText(
        9,
        'k.jsonl',
        summaryOf({ counts, lines: { ...noImportLines(), invalid }, keyLines: 7, fileKeys: 7 })
      )
    ).toBe(
      'Imported keys into db9 from k.jsonl. 0 keys written. 7 lines were not valid: the first 5 on lines 3 (not JSON), 4 (not JSON), 5 (not JSON), 6 (not JSON) and 8 (not JSON).'
    );
  });

  it('a run that did not read every line says nothing of the summary count', () => {
    for (const ended of ['stopped', 'time', 'serverStop'] as const) {
      expect(
        importEndText(9, 'k.jsonl', summaryOf({ ended, keyLines: 3, fileKeys: 9 }))
      ).not.toContain("The file's summary");
    }
  });

  it('the Stop toast keeps the lines to fix, and says Scan again after a write', () => {
    const counts = { ...noImportCounts(), written: 4, invalid: 1 };
    const lines = { ...noImportLines(), invalid: [{ line: 3, reason: 'tooLong' }] };
    expect(importStopText(9, summaryOf({ ended: 'stopped', counts, lines }))).toBe(
      'Import into db9 stopped. 4 keys were written before it. They stay. The rest of the file was not read. 1 line was not valid: line 3 (over 64 MiB). Scan again to see the keys.'
    );
    expect(importStopText(9, summaryOf({ ended: 'stopped' }))).toBe(
      'Import into db9 stopped. 0 keys were written before it. They stay. The rest of the file was not read.'
    );
  });
});

describe('the lines to fix outlast the toast', () => {
  /** Runs the operation over `lines`; answers the toasts, the log row's end and the operation. */
  async function ended(lines: string[]) {
    const toasts: { message: string; level: string; persist?: true }[] = [];
    const off = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push(event.payload as (typeof toasts)[number]);
    });
    const { owner, logs } = recordingOwner();
    const operationsModel = new OperationsModel();
    const { deps } = fakeDeps();
    startRedisKeysImport(
      { ...deps, operationsModel, operationLogsModel: { owner } as never },
      {
        profile: { id: 'p', name: 'P', target: { revision: 1 }, storeResultDocs: null } as never,
        database: 9,
        mode: 'replace',
        operationId: 'op-end',
        filePath: fileOf(lines),
        size: 1,
        source: 'sidebar'
      }
    );
    try {
      for (let i = 0; i < 100 && logs[0]?.end === undefined; i++) await Bun.sleep(10);
    } finally {
      off();
    }
    const operation = operationsModel.getAll().find((one) => one.id === 'op-end');
    return { toasts, end: logs[0]?.end, operation };
  }

  it('a toast that lists lines stays, and the log row and the operation keep the same words', async () => {
    const { toasts, end, operation } = await ended([HEADER, ...keys(1), 'not json', SUMMARY(2)]);
    const facts = '1 key written. 1 line was not valid: line 3 (not JSON).';
    expect(toasts).toEqual([
      {
        message: `Imported keys into db9 from keys.jsonl. ${facts} Scan again to see the keys.`,
        level: 'info',
        persist: true
      }
    ]);
    expect(end?.transfer?.endText).toBe(facts);
    expect(operation?.progressDescription).toBe(toasts[0]?.message);
  });

  it('a toast with no line to fix keeps its timer', async () => {
    const { toasts, end } = await ended([HEADER, ...keys(1), SUMMARY(1)]);
    expect(toasts[0]).not.toHaveProperty('persist');
    expect(end?.transfer?.endText).toBe('1 key written.');
  });
});

describe('the log row', () => {
  it('counts a key another client made during the import as one kept, beside those that existed', async () => {
    const { owner, logs } = recordingOwner();
    const { deps } = fakeDeps({
      onPipeline: (names, call) =>
        call === 2
          ? [ok(), ...names.slice(1, -1).map(() => ok('QUEUED')), { kind: 'null' }]
          : call === 3
            ? [ok(), { kind: 'integer', text: '1' }]
            : undefined
    });
    startRedisKeysImport(
      { ...deps, operationsModel: new OperationsModel(), operationLogsModel: { owner } as never },
      {
        profile: { id: 'p', name: 'P', target: { revision: 1 }, storeResultDocs: null } as never,
        database: 9,
        mode: 'skip',
        operationId: 'op-log',
        filePath: fileOf([HEADER, ...keys(2), SUMMARY(2)]),
        size: 1,
        source: 'sidebar'
      }
    );
    for (let i = 0; i < 100 && logs[0]?.end === undefined; i++) await Bun.sleep(10);
    expect(logs[0]?.end).toMatchObject({
      counts: { affected: '0' },
      transfer: { format: 'jsonl', duplicates: '2' }
    });
  });
});
