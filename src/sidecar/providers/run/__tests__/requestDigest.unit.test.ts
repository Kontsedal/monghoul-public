import { describe, expect, it } from 'bun:test';
import type { MongoRequest, MongoRunPolicy } from '@shared/providers/queryRun';
import { mongoDigestTuple, mongoExecutionDigest } from '@sidecar/providers/run/requestDigest';

/**
 * The canonical execution digest of a MongoDB run. The expected hashes were computed by a
 * separate encoder (Python `json.dumps` with compact separators and `ensure_ascii=False`, then
 * SHA-256), so these fixtures check the encoding, not only that the function agrees with itself.
 */

const request = (overrides: Partial<MongoRequest> = {}): MongoRequest => ({
  version: 1,
  providerId: 'mongodb',
  kind: 'javascript',
  database: 'shop',
  text: 'db.orders.find()',
  ...overrides
});

const USER: MongoRunPolicy = {
  sandboxOrigin: 'user',
  logOrigin: 'user',
  bypassWriteProtection: false
};

describe('mongoExecutionDigest', () => {
  it('encodes the fixed array of the plan', () => {
    expect(
      mongoDigestTuple({
        connectionId: 'c1',
        configRevision: 3,
        request: request(),
        resultLimit: 1000,
        policy: USER
      })
    ).toEqual([
      1,
      'c1',
      3,
      'mongodb',
      1,
      'javascript',
      'shop',
      null,
      'db.orders.find()',
      [],
      1000,
      null,
      ['mongodb-v1', 'user', false],
      'user',
      null
    ]);
  });

  it('matches the independent encoder for a plain run', () => {
    expect(
      mongoExecutionDigest({
        connectionId: 'c1',
        configRevision: 3,
        request: request(),
        resultLimit: 1000,
        policy: USER
      })
    ).toBe('72acec4f04ada04839048231dee900db8f4130a65bfd9ed07a8438164f38a14a');
  });

  it('matches it for non-ASCII text, quotes, a read preference and an MCP policy', () => {
    expect(
      mongoExecutionDigest({
        connectionId: 'c1',
        configRevision: 3,
        request: request({
          database: 'café',
          text: 'db.cé.find({ a: "é" })',
          readPreference: 'secondaryPreferred'
        }),
        resultLimit: 50,
        policy: { sandboxOrigin: 'mcp', logOrigin: 'mcp', bypassWriteProtection: true }
      })
    ).toBe('620b8eeb75221475c19fbced20986795ba51737317e3ebe08338020ae6a7d786');
  });

  it('changes with every input that decides what runs, and only with those', () => {
    const base = {
      connectionId: 'c1',
      configRevision: 3,
      request: request(),
      resultLimit: 1000,
      policy: USER
    };
    const digest = mongoExecutionDigest(base);
    const variants = [
      { ...base, connectionId: 'c2' },
      { ...base, configRevision: 4 },
      { ...base, request: request({ database: 'shop2' }) },
      { ...base, request: request({ text: 'db.orders.find() ' }) },
      { ...base, request: request({ readPreference: 'primary' }) },
      { ...base, resultLimit: 999 },
      { ...base, policy: { ...USER, sandboxOrigin: 'mcp' as const } },
      { ...base, policy: { ...USER, logOrigin: 'mcp' as const } },
      { ...base, policy: { ...USER, bypassWriteProtection: true } }
    ];
    for (const variant of variants) {
      expect(mongoExecutionDigest(variant)).not.toBe(digest);
    }
    expect(mongoExecutionDigest({ ...base })).toBe(digest);
  });
});
