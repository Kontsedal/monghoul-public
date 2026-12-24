import {
  cutStripText,
  emptyReplyText,
  itemCount,
  itemNoun,
  keptCount,
  replyRaw,
  replyRawText,
  scalarLine,
  shownView,
  supportedViews
} from '@renderer/features/redis/console/redisConsole.reply';
import {
  errorPanelOf,
  isPreviousResult,
  NOT_SENT_TEXT,
  redisOutcome,
  stopWordsOf
} from '@renderer/features/redis/console/redisConsole.result';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { describe, expect, it } from 'vitest';

/**
 * What a console's result area shows: the outcome of a stored result, the error panel and the
 * stop words, and each reply kind in the Raw view with every digit and byte kept.
 */

const b64 = (bytes: Buffer | string) => Buffer.from(bytes).toString('base64');
const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: b64(text), size: Buffer.byteLength(text) }
});

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  requestRevision: 2,
  commandClass: 'read',
  reply: bulk('v'),
  completeness: { complete: true, reason: 'complete' },
  ...patch
});
const failed = (code: string, message = 'words', prefix?: string) =>
  result({
    status: 'error',
    reply: undefined,
    error: { code, message, retryable: false, ...(prefix ? { prefix } : {}) }
  });

describe('redisOutcome', () => {
  it('reads each stored result', () => {
    expect(redisOutcome(undefined, '0')).toEqual({ kind: 'never' });
    expect(redisOutcome({ unavailable: 'version' }, '0')).toEqual({
      kind: 'unavailable',
      reason: 'version'
    });
    expect(redisOutcome(result(), '0').kind).toBe('success');
    expect(redisOutcome(result({ database: '3' }), '0').kind).toBe('never');
    expect(redisOutcome(result({ rowsWithheld: true, reply: undefined }), '0').kind).toBe(
      'notSaved'
    );
    expect(redisOutcome(result({ status: 'cancelled', reply: undefined }), '0').kind).toBe(
      'cancelled'
    );
    expect(
      ['QUERY_TIMEOUT', 'QUERY_INTERRUPTED', 'STATEMENT_NOT_SUPPORTED', 'CONNECTION_LOST', 'X'].map(
        (code) => redisOutcome(failed(code), '0').kind
      )
    ).toEqual(['timeout', 'interrupted', 'refused', 'connectionLost', 'error']);
    expect(redisOutcome(result({ status: 'error', reply: undefined }), '0')).toMatchObject({
      kind: 'error',
      error: { code: 'QUERY_FAILED' }
    });
  });

  it('a write with no reply after the send is unknown, with no Retry; a read-only refusal is Not run', () => {
    const lost = result({
      status: 'unknown',
      commandClass: 'write',
      reply: undefined,
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'It may have run.', retryable: false }
    });
    const outcome = redisOutcome(lost, '0');
    expect(outcome.kind).toBe('unknown');
    if (!('error' in outcome)) throw new Error('no error');
    // The SQL draft's words and look: no code pill, prose, and the warning tone (rd22 N6).
    expect(errorPanelOf(outcome)).toEqual({
      title: 'Write outcome unknown',
      pill: null,
      message: 'It may have run.',
      actions: ['copy'],
      tone: 'warning',
      prose: true
    });
    // An unknown status with no error still reads as unknown.
    expect(redisOutcome(result({ status: 'unknown', reply: undefined }), '0').kind).toBe('unknown');
    const readOnly = redisOutcome(failed('WRITE_DISABLED', 'This connection is read-only.'), '0');
    expect(readOnly.kind).toBe('refused');
    if (!('error' in readOnly)) throw new Error('no error');
    expect(errorPanelOf(readOnly)).toMatchObject({ title: 'Not run', actions: ['copy'] });
  });

  it('a write that never went out is Not sent, with Retry, whatever its code', () => {
    for (const code of ['CONNECTION_LOST', 'QUERY_TIMEOUT', 'WRITE_NOT_RECORDED']) {
      const outcome = redisOutcome(
        result({
          status: 'error',
          commandClass: 'write',
          reply: undefined,
          writeOutcome: 'not-dispatched',
          error: { code, message: 'connect ECONNREFUSED', retryable: false }
        }),
        '0'
      );
      expect([code, outcome.kind]).toEqual([code, 'notSent']);
      if (!('error' in outcome)) throw new Error('no error');
      expect(errorPanelOf(outcome)).toEqual({
        title: 'Not sent',
        pill: 'NOT SENT',
        message: `connect ECONNREFUSED ${NOT_SENT_TEXT}`,
        actions: ['copy', 'retry'],
        tone: 'error',
        prose: false
      });
    }
  });

  it('a committed write kept off disk still reads as a success', () => {
    const kept = result({
      commandClass: 'write',
      writeOutcome: 'committed',
      reply: undefined,
      rowsWithheld: true
    });
    expect(redisOutcome(kept, '0').kind).toBe('success');
    expect(emptyReplyText(kept)).toBe('The write ran. Monghoul did not keep its reply.');
  });

  it('a write answered from its receipt says it ran and kept no reply', () => {
    expect(emptyReplyText(result({ reply: undefined, writeOutcome: 'committed' }))).toBe(
      'The write ran. Monghoul did not keep its reply.'
    );
    expect(emptyReplyText(result({ reply: undefined }))).toBeNull();
  });

  it('marks a result of an older revision, or with an edit waiting', () => {
    expect(isPreviousResult(result(), 2, false)).toBe(false);
    expect(isPreviousResult(result(), 3, false)).toBe(true);
    expect(isPreviousResult(result(), 2, true)).toBe(true);
    expect(isPreviousResult(result({ requestRevision: undefined }), 9, true)).toBe(false);
  });
});

describe('errorPanelOf and stopWordsOf', () => {
  const panel = (r: RedisResult) => {
    const outcome = redisOutcome(r, '0');
    if (!('error' in outcome)) throw new Error('no error');
    return errorPanelOf(outcome);
  };

  it('gives each error its title, pill and actions; the titles say command', () => {
    expect(panel(failed('QUERY_FAILED', 'WRONGTYPE x', 'WRONGTYPE'))).toEqual({
      title: 'Command Error',
      pill: 'WRONGTYPE',
      message: 'WRONGTYPE x',
      actions: ['copy', 'retry'],
      tone: 'error',
      prose: false
    });
    expect(panel(failed('QUERY_FAILED')).pill).toBe('QUERY_FAILED');
    expect(panel(failed('QUERY_TIMEOUT'))).toMatchObject({
      title: 'Command timed out',
      actions: ['copy', 'retry']
    });
    expect(panel(failed('QUERY_INTERRUPTED'))).toMatchObject({
      title: 'Command interrupted',
      pill: null
    });
    expect(panel(failed('CONNECTION_LOST')).title).toBe('Connection lost');
    expect(panel(failed('CONNECTION_REFUSED'))).toMatchObject({
      title: 'Could not connect',
      pill: 'CONNECTION_REFUSED',
      actions: ['copy', 'retry']
    });
    expect(panel(failed('CAPABILITY_UNAVAILABLE'))).toMatchObject({
      title: 'Not available',
      actions: ['copy']
    });
    expect(panel(failed('STATEMENT_NOT_SUPPORTED', 'KEYS reads every key.'))).toEqual({
      title: 'Not run',
      pill: 'NOT RUN',
      message: 'KEYS reads every key.',
      actions: ['copy'],
      tone: 'error',
      prose: false
    });
    expect(
      panel(failed('STATEMENT_NOT_SUPPORTED', 'Line 2: This quote is not closed.')).actions
    ).toEqual(['copy', 'showInEditor']);
  });

  it('says how a stop ended', () => {
    const stopped = (cancellation: RedisResult['cancellation']) =>
      stopWordsOf(result({ status: 'cancelled', ...(cancellation ? { cancellation } : {}) }))
        .detail;
    expect(stopped({ reason: 'user', confirmation: 'server-confirmed' })).toBe(
      'The server confirmed the stop.'
    );
    expect(stopped({ reason: 'user', confirmation: 'not-dispatched' })).toBe(
      'The command was not sent.'
    );
    expect(stopped({ reason: 'user', confirmation: 'client-disconnected' })).toBe(
      'The server did not confirm the stop. Monghoul closed the connection.'
    );
    expect(stopped({ reason: 'closed', confirmation: 'client-disconnected' })).toBe(
      'The connection closed.'
    );
    expect(stopWordsOf(result({ status: 'cancelled' })).title).toBe('Command stopped.');
  });
});

describe('the Raw view', () => {
  it('keeps every digit and byte, and says the kind', () => {
    const reply: RedisReplyJson = {
      kind: 'array',
      items: [
        { kind: 'integer', text: '9007199254740993' },
        { kind: 'double', text: '0.30000000000000004' },
        { kind: 'double', text: 'inf' },
        { kind: 'bignum', text: '3492890328409238509324850943850943825024385' },
        { kind: 'bulk', bytes: { base64: b64(Buffer.from([0xff, 0x00])), size: 2 } },
        { kind: 'bulk', bytes: { base64: b64('abc'), size: 9 } },
        { kind: 'verbatim', format: 'txt', bytes: { base64: b64('hi'), size: 2 } },
        { kind: 'error', bytes: { base64: b64('ERR no'), size: 6 } },
        { kind: 'boolean', value: true },
        { kind: 'null' }
      ],
      cut: { kept: 10, total: 12 }
    };
    expect(replyRaw(reply)).toEqual({
      kind: 'array',
      items: [
        { kind: 'integer', text: '9007199254740993' },
        { kind: 'double', text: '0.30000000000000004' },
        { kind: 'double', text: 'inf' },
        { kind: 'bignum', text: '3492890328409238509324850943850943825024385' },
        { kind: 'bulk', base64: '/wA=', size: 2 },
        { kind: 'bulk', text: 'abc', size: 9, cut: true },
        { kind: 'verbatim', format: 'txt', text: 'hi', size: 2 },
        { kind: 'error', text: 'ERR no', size: 6 },
        { kind: 'boolean', value: true },
        { kind: 'null' }
      ],
      cut: { kept: 10, total: 12 }
    });
    expect(replyRawText({ kind: 'integer', text: '9007199254740993' })).toContain(
      '"text": "9007199254740993"'
    );
  });

  it('writes a map entry by entry, a repeated key too, and keeps attributes', () => {
    const map: RedisReplyJson = {
      kind: 'map',
      entries: [
        [bulk('k'), bulk('1')],
        [bulk('k'), bulk('2')]
      ],
      attributes: [[bulk('ttl'), { kind: 'integer', text: '3' }]]
    };
    expect(replyRaw(map)).toEqual({
      kind: 'map',
      entries: [
        { key: { kind: 'bulk', text: 'k', size: 1 }, value: { kind: 'bulk', text: '1', size: 1 } },
        { key: { kind: 'bulk', text: 'k', size: 1 }, value: { kind: 'bulk', text: '2', size: 1 } }
      ],
      attributes: [
        { key: { kind: 'bulk', text: 'ttl', size: 3 }, value: { kind: 'integer', text: '3' } }
      ]
    });
  });
});

describe('the views and the counts', () => {
  const table = {
    kind: 'tabular' as const,
    columns: [],
    rows: [],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete' as const,
      continuation: null,
      rerunRequired: false
    }
  };

  it('offers Table for a flat reply, Tree for a container, Raw always, Chart for a table; a stored choice it lacks falls back', () => {
    const flat = result({ reply: { kind: 'array', items: [bulk('a')] }, table });
    const nested = result({ reply: { kind: 'array', items: [{ kind: 'array', items: [] }] } });
    const scalar = result();
    expect(supportedViews(flat)).toEqual(['table', 'tree', 'raw', 'chart']);
    expect(supportedViews(nested)).toEqual(['tree', 'raw']);
    expect(supportedViews(scalar)).toEqual(['raw']);
    expect([
      shownView(flat, undefined),
      shownView(nested, undefined),
      shownView(scalar, undefined)
    ]).toEqual(['table', 'tree', 'raw']);
    expect(shownView(flat, 'raw')).toBe('raw');
    expect(shownView(scalar, 'table')).toBe('raw');
  });

  it("counts a cut container by the server's total, and names a map's entries", () => {
    expect(itemCount({ kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 100 } })).toBe(
      100
    );
    expect(itemCount({ kind: 'map', entries: [[bulk('a'), bulk('b')]] })).toBe(1);
    expect([itemCount(bulk('a')), itemCount({ kind: 'null' }), itemCount(undefined)]).toEqual([
      1, 0, 0
    ]);
    expect(itemNoun({ kind: 'map', entries: [] })).toEqual({ one: 'entry', many: 'entries' });
    // A scalar is one value; a container's items are items.
    expect(itemNoun(bulk('a'))).toEqual({ one: 'value', many: 'values' });
    expect(itemNoun({ kind: 'array', items: [] }).many).toBe('items');
    expect(keptCount({ kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 100 } })).toBe(1);
    expect(keptCount({ kind: 'map', entries: [[bulk('a'), bulk('b')]] })).toBe(1);
    expect([keptCount(bulk('a')), keptCount({ kind: 'null' })]).toEqual([1, 0]);
  });

  it('prints a scalar as redis-cli does', () => {
    expect(scalarLine({ kind: 'integer', text: '42' })).toBe('(integer) 42');
    expect(scalarLine({ kind: 'double', text: 'inf' })).toBe('(double) inf');
    expect(scalarLine({ kind: 'bignum', text: '1' })).toBe('(bignum) 1');
    expect(scalarLine({ kind: 'boolean', value: false })).toBe('(false)');
    expect(scalarLine({ kind: 'null' })).toBe('(nil)');
    expect(scalarLine(bulk('hi'))).toBe('"hi"');
    expect(scalarLine({ ...bulk('OK'), kind: 'simple' } as never)).toBe('OK');
    expect(scalarLine({ ...bulk('ERR x'), kind: 'error' } as never)).toBe('(error) ERR x');
    expect(scalarLine({ kind: 'bulk', bytes: { base64: '/w==', size: 1 } })).toBe(
      '(bytes) 1 bytes'
    );
    expect(scalarLine({ kind: 'array', items: [] })).toBeNull();
    expect(scalarLine(undefined)).toBeNull();
  });

  it('says why a reply is cut, and why a null came after a cut block time', () => {
    const cut = (reason: RedisResult['completeness']['reason'], reply?: RedisReplyJson) =>
      cutStripText(
        result({ completeness: { complete: false, reason }, ...(reply ? { reply } : {}) })
      );
    expect(
      cut('item-limit', { kind: 'array', items: [], cut: { kept: 10000, total: 100000 } })
    ).toBe('Showing the first 10,000 of 100,000 items.');
    expect(cut('item-limit')).toBe('Some lists are cut at 10,000 items.');
    expect(cut('byte-limit')).toBe('The reply is cut at 8 MiB.');
    expect(cut('value-limit')).toBe('Some values are cut at 1 MiB.');
    expect(cut('depth-limit')).toBe('The reply nests deeper than 64 levels. The rest is cut.');
    expect(cutStripText(result())).toBeNull();
    const blocked = result({
      reply: { kind: 'null' },
      notices: [{ code: 'block-cut', text: 'A wait with no end was cut to 1000 ms.' }]
    });
    expect(emptyReplyText(blocked)).toBe('The server returned no entries before the time ran out.');
    expect(emptyReplyText(result({ reply: { kind: 'null' } }))).toBeNull();
    // Only a null reply reads as no entries.
    expect(emptyReplyText({ ...blocked, reply: bulk('v') })).toBeNull();
  });
});
