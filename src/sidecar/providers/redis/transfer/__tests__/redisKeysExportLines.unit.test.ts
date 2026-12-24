import { describe, expect, it } from 'bun:test';
import { exportSkipText, noSkips } from '@shared/providers/redis/redisKeysExport';
import {
  bytesJson,
  headerLineOf,
  keyLineOf,
  summaryLineOf,
  ttlToken
} from '@sidecar/providers/redis/transfer/redisKeysExportLines';

/**
 * The lines of the Export keys file: exact bytes as text or base64, the server's text for a TTL,
 * one JSON value a line.
 */

const bytes = (...values: number[]) => Uint8Array.from(values);
const back = (json: { text: string } | { base64: string }) =>
  'text' in json ? Buffer.from(json.text, 'utf8') : Buffer.from(json.base64, 'base64');

describe('bytesJson', () => {
  it('keeps valid UTF-8 as text, with a BOM, NUL, control characters and U+2028', () => {
    for (const text of ['héllo', '﻿start', 'a\u0000b', 'line\nbreak\t', 'x y', '']) {
      const json = bytesJson(Buffer.from(text, 'utf8'));
      expect(json).toEqual({ text });
      // One JSON value a line: a parse gives the same bytes back.
      expect(back(JSON.parse(JSON.stringify(json)))).toEqual(Buffer.from(text, 'utf8'));
    }
  });

  it('writes bytes that are not UTF-8 as base64, and they come back exactly', () => {
    for (const value of [bytes(0x00, 0xff), bytes(0xc3), bytes(0xed, 0xa0, 0x80)]) {
      const json = bytesJson(value);
      expect(json).toEqual({ base64: Buffer.from(value).toString('base64') });
      expect(Uint8Array.from(back(json))).toEqual(value);
    }
  });
});

describe('ttlToken', () => {
  it('is null for no expiry and the digits for a TTL, every digit kept', () => {
    expect(ttlToken('-1')).toBe('null');
    expect(ttlToken('0')).toBe('0');
    expect(ttlToken('45000')).toBe('45000');
    expect(ttlToken('9007199254740993')).toBe('9007199254740993');
    for (const text of ['-2', 'abc', '01', '', '1.5']) expect(ttlToken(text)).toBe('null');
  });
});

describe('the lines', () => {
  it('a key line is one JSON value with the key, the type, the TTL token and the value', () => {
    const line = keyLineOf(bytes(0x62, 0x00, 0xff), 'zset', '9007199254740993', {
      members: [[{ text: 'top' }, 'inf']]
    });
    expect(line).not.toContain('\n');
    expect(line).toContain('"ttlMs":9007199254740993,');
    expect(JSON.parse(line)).toEqual({
      key: { base64: Buffer.from([0x62, 0x00, 0xff]).toString('base64') },
      type: 'zset',
      ttlMs: 9007199254740992,
      value: { members: [[{ text: 'top' }, 'inf']] }
    });
    expect(JSON.parse(keyLineOf(Buffer.from('k'), 'string', '-1', { text: 'v' }))).toMatchObject({
      key: { text: 'k' },
      ttlMs: null
    });
  });

  it('the header and the summary', () => {
    const header = {
      monghoulRedisKeys: 1 as const,
      server: 'valkey' as const,
      serverVersion: '8.1.1',
      database: 3,
      exportedAt: '2026-11-02T10:00:00.000Z',
      pattern: 'user:*',
      type: null
    };
    expect(JSON.parse(headerLineOf(header))).toEqual(header);
    const summary = {
      keys: 9,
      skipped: { ...noSkips(), otherType: 1 },
      ended: 'complete' as const
    };
    expect(JSON.parse(summaryLineOf(summary))).toEqual({ summary });
  });
});

describe('exportSkipText', () => {
  it('names each reason with its count, and nothing when no key was skipped', () => {
    expect(exportSkipText(noSkips())).toBe('');
    expect(exportSkipText({ ...noSkips(), otherType: 1 })).toBe(
      '1 key skipped: 1 of a type Export keys does not write.'
    );
    expect(exportSkipText({ ...noSkips(), gone: 2, tooLarge: 1500 })).toBe(
      '1,502 keys skipped: 2 expired or deleted during the export, 1,500 over 32 MiB.'
    );
  });
});
