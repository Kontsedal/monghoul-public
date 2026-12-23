import { describe, expect, it, spyOn } from 'bun:test';
import { noSkips } from '@shared/providers/redis/redisKeysExport';
import {
  REDIS_TELEMETRY_FIELDS,
  redisCommandCounts,
  redisKeysExportPayload,
  redisKeysImportPayload,
  redisRunBase,
  redisTestFields
} from '@sidecar/providers/redis/redisTrack';
import { createRedisExecutor } from '@sidecar/providers/redis/run/redisExecutor';
import { getTelemetry } from '@sidecar/telemetry';

/**
 * Redis telemetry: the command counts of a run's text, the Test Connection's server facts, the key
 * export's buckets, and an allow list that every payload keeps. The text of each case holds a key,
 * a password, a host and a profile name, and no payload holds any of them.
 */

/** What the cases plant; no payload may hold one. */
const PLANTED = ['user:secret-key', 'hunter2', '10.0.0.7', 'prod-redis', 'session:'];

/** The words a payload's text value may be. */
const WORDS = new Set([
  'redis',
  'valkey',
  'jsonl',
  'user',
  'mcp',
  '<100ms',
  '100ms-1s',
  '1s-5s',
  '5s-30s',
  '>30s',
  '<100',
  '100-1k',
  '1k-10k',
  '10k-100k',
  '>100k'
]);

function allowed(payload: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(payload)) {
    expect(REDIS_TELEMETRY_FIELDS.has(name), name).toBe(true);
    if (typeof value === 'string') expect(WORDS.has(value), `${name}: ${value}`).toBe(true);
    else expect(['boolean', 'number'], name).toContain(typeof value);
  }
  const text = JSON.stringify(payload);
  for (const word of PLANTED) expect(text).not.toContain(word);
}

describe('redisCommandCounts', () => {
  it('counts the reads and the writes, a block inner commands each, nothing for a refused line', () => {
    expect(redisCommandCounts('GET user:secret-key')).toEqual({
      read_commands: 1,
      write_commands: 0,
      in_block: false
    });
    expect(
      redisCommandCounts('MULTI\nGET user:secret-key\nHGETALL session:1\nTTL a\nEXEC')
    ).toEqual({ read_commands: 3, write_commands: 0, in_block: true });
    expect(redisCommandCounts('SET k v\nDEL k\nGET k')).toEqual({
      read_commands: 1,
      write_commands: 2,
      in_block: false
    });
    // KEYS and AUTH are refused, a broken quote does not parse: none counts.
    expect(redisCommandCounts('KEYS *\nAUTH admin hunter2\nGET "open')).toEqual({
      read_commands: 0,
      write_commands: 0,
      in_block: false
    });
    expect(redisCommandCounts('')).toEqual({
      read_commands: 0,
      write_commands: 0,
      in_block: false
    });
  });
});

describe('the payloads keep the allow list', () => {
  it("a run's base, a test's server facts and an export's buckets", () => {
    const base = redisRunBase('MULTI\nGET user:secret-key\nEXEC', 'mcp', 250);
    expect(base).toEqual({
      provider: 'redis',
      duration_bucket: '100ms-1s',
      origin: 'mcp',
      read_commands: 1,
      write_commands: 0,
      in_block: true
    });
    allowed(base);
    expect(redisTestFields({ serverKind: 'valkey', serverVersion: '8.1.11' })).toEqual({
      server_kind: 'valkey',
      server_major: 8
    });
    expect(redisTestFields({ serverKind: 'redis', serverVersion: 'unknown' })).toEqual({
      server_kind: 'redis'
    });
    allowed(redisTestFields({ serverKind: 'redis', serverVersion: '7.4.1' }));
    const exported = redisKeysExportPayload(
      { keys: 12_300, skipped: { ...noSkips(), otherType: 1, gone: 150 }, ended: 'complete' },
      40_000
    );
    expect(exported).toEqual({
      provider: 'redis',
      format: 'jsonl',
      doc_count_bucket: '10k-100k',
      duration_bucket: '>30s',
      skipped_bucket: '100-1k'
    });
    allowed(exported);
  });

  it("the executor's events, a success, a failure and a stop, hold the counts and nothing typed", () => {
    const executor = createRedisExecutor({} as never);
    const input = {
      origin: 'user',
      request: { kind: 'command', providerId: 'redis', database: '0', text: 'GET user:secret-key' },
      profile: { name: 'prod-redis', target: { config: { host: '10.0.0.7' } } }
    } as never;
    const result = (patch: object) =>
      ({
        version: 1,
        providerId: 'redis',
        operationId: 'op',
        requestDigest: 'd',
        status: 'success',
        executedAt: '2026-11-02T00:00:00.000Z',
        executionTimeMs: 1,
        connectionTimeMs: 1,
        database: '0',
        requestRevision: 1,
        command: 'GET',
        commandClass: 'read',
        completeness: { complete: true, reason: 'complete' },
        ...patch
      }) as never;
    const sent: [string, Record<string, unknown>][] = [];
    const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
      sent.push([event, (properties ?? {}) as Record<string, unknown>]);
    });
    try {
      executor.track(input, { status: 'success', result: result({}) }, 5);
      executor.track(
        input,
        {
          status: 'error',
          result: result({
            status: 'error',
            error: { code: 'QUERY_FAILED', message: 'ERR hunter2', retryable: false }
          })
        },
        5
      );
      executor.track(input, { status: 'cancelled', result: result({ status: 'cancelled' }) }, 5);
    } finally {
      spy.mockRestore();
    }
    expect(sent.map(([event]) => event)).toEqual([
      'query:executed',
      'query:failed',
      'query:cancelled'
    ]);
    for (const [, properties] of sent) {
      expect(properties).toMatchObject({ provider: 'redis', read_commands: 1, write_commands: 0 });
      // The failure's category is a fixed word of the app's own list.
      const { error_category: category, ...rest } = properties;
      allowed(rest);
      if (category !== undefined) expect(typeof category).toBe('string');
    }
  });
});

describe('Import keys', () => {
  it('sends the keys written and not written as buckets, and nothing of a key or a file', () => {
    expect(redisKeysImportPayload(12_300, 150, 40_000)).toEqual({
      provider: 'redis',
      format: 'jsonl',
      doc_count_bucket: '10k-100k',
      duration_bucket: '>30s',
      skipped_bucket: '100-1k'
    });
  });
});
