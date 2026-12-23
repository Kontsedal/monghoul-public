import { describe, expect, it } from 'bun:test';
import {
  PAGE_NO_LONGER_FITS,
  readRedisKey
} from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { infoCommandOf } from '@sidecar/providers/redis/redisReaders/other';
import { b64, inspectorServer, keysOf } from '@tests/helpers/servers/inspectorServer';

/**
 * The reader of a type with no reader: no value command, and the info command of a known module
 * type for a console draft.
 */

const KEYS = () =>
  keysOf({
    'vset:items': { type: 'vectorset', encoding: 'raw', memory: 900 },
    'bf:seen': { type: 'MBbloom--', encoding: 'raw' },
    'ts:temp': { type: 'TSDB-TYPE', encoding: 'raw' },
    'odd:mod': { type: 'constructor', encoding: 'raw' }
  });

describe('the other reader', () => {
  it('answers none with the info command of the type, and sends no value command', async () => {
    const server = inspectorServer(KEYS());
    const answer = await readRedisKey(server.read, {
      connectionId: 'rd1',
      database: 0,
      key: b64('vset:items'),
      cursor: '0'
    });
    expect(answer).toMatchObject({
      state: 'ok',
      fact: { type: 'vectorset', memory: '900' },
      value: { shape: 'none', infoCommand: 'VINFO' },
      page: { cursor: '0', next: null, unit: 'items', kept: 0, cut: null }
    });
    expect(answer.fact.size).toBeUndefined();
    // A type with no size command sends TYPE in its place, then MEMORY and the closing TYPE.
    expect(server.names()).toEqual([
      ['TYPE', 'PTTL', 'OBJECT'],
      ['TYPE', 'MEMORY', 'TYPE']
    ]);
  });

  it('names each module type info command; another word has none', () => {
    expect(infoCommandOf('MBbloom--')).toBe('BF.INFO');
    expect(infoCommandOf('TSDB-TYPE')).toBe('TS.INFO');
    expect(infoCommandOf('MBbloomCF')).toBe('CF.INFO');
    expect(infoCommandOf('constructor')).toBeNull();
    expect(infoCommandOf(undefined)).toBeNull();
  });

  it('a later cursor does not fit', async () => {
    const server = inspectorServer(KEYS());
    expect(
      await readRedisKey(server.read, {
        connectionId: 'rd1',
        database: 0,
        key: b64('ts:temp'),
        cursor: '5',
        expect: 'TSDB-TYPE'
      })
    ).toMatchObject({ state: 'error', error: PAGE_NO_LONGER_FITS });
  });
});
