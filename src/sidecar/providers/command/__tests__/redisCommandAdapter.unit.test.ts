import { describe, expect, it } from 'bun:test';
import { COMMAND_TEXT_BYTES } from '@shared/providers/command/commandRequest';
import {
  redisCommandAdaptersOf,
  redisRequestSchema
} from '@sidecar/providers/command/redisCommandAdapter';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  providerRegistry
} from '@sidecar/providers/providerRegistry';

/**
 * Redis's command adapter, its first form: the strict request schema, and the adapter only in a
 * registry that holds Redis.
 */

const REQUEST = {
  version: 1,
  providerId: 'redis',
  kind: 'command',
  database: '3',
  text: 'GET user:1'
} as const;

describe('redisRequestSchema', () => {
  it('takes a request with a database index and a text', () => {
    expect(redisRequestSchema.parse(REQUEST)).toEqual(REQUEST);
    expect(redisRequestSchema.safeParse({ ...REQUEST, database: '0' }).success).toBe(true);
    expect(redisRequestSchema.safeParse({ ...REQUEST, text: '' }).success).toBe(true);
  });

  it('refuses another engine, a SQL field, a bad index and a text past the bound', () => {
    for (const bad of [
      { ...REQUEST, providerId: 'kv-test' },
      { ...REQUEST, kind: 'sql' },
      { ...REQUEST, parameters: [] },
      { ...REQUEST, schema: null },
      { ...REQUEST, database: '03' },
      { ...REQUEST, database: '-1' },
      { ...REQUEST, database: 'db0' },
      { ...REQUEST, version: 2 },
      { ...REQUEST, text: 'x'.repeat(COMMAND_TEXT_BYTES + 1) }
    ]) {
      expect(redisRequestSchema.safeParse(bad).success).toBe(false);
    }
    // The bound counts UTF-8 bytes, not characters.
    const wide = 'é'.repeat(COMMAND_TEXT_BYTES / 2);
    expect(redisRequestSchema.safeParse({ ...REQUEST, text: wide }).success).toBe(true);
    expect(redisRequestSchema.safeParse({ ...REQUEST, text: `${wide}x` }).success).toBe(false);
  });
});

describe('redisCommandAdaptersOf', () => {
  it('builds the adapter only when the registry holds Redis, with no run when no deps are given', () => {
    const [adapter] = redisCommandAdaptersOf(providerRegistry);
    expect(adapter?.providerId).toBe('redis');
    expect(adapter?.displayName).toBe('Redis');
    expect(adapter?.run).toBeUndefined();
    expect(redisCommandAdaptersOf(createProviderRegistry([MONGODB_PROVIDER]))).toEqual([]);
  });
});

describe("the adapter's run", () => {
  const plan = {
    text: 'HGETALL h',
    commands: 1,
    facts: { commandClass: 'read', command: 'HGETALL', destructive: false }
  } as const;
  const asked: string[] = [];
  const deps = {
    profile: async (id: string) => {
      asked.push(`profile ${id}`);
      return { id } as never;
    },
    run: async () => {
      asked.push('run');
      return { status: 'success' } as never;
    }
  };
  const [adapter] = redisCommandAdaptersOf(providerRegistry, deps);
  const run = adapter?.run;

  it('plans with the table, a write included', () => {
    expect(run?.plan('GET k', { database: '0', caller: 'user' }).facts).toEqual({
      commandClass: 'read',
      command: 'GET',
      destructive: false
    });
    expect(() => run?.plan('KEYS *', { database: '0', caller: 'user' })).toThrow();
    expect(run?.plan('SET k v', { database: '0', caller: 'mcp' }).facts).toEqual({
      commandClass: 'write',
      command: 'SET',
      destructive: false
    });
  });

  it('gives the policy, no review reason and the change of a plan', () => {
    expect(run?.policyOf(plan, 'mcp', 7)).toEqual({
      commandClass: 'read',
      command: 'HGETALL',
      logOrigin: 'mcp',
      requestRevision: 7
    });
    expect(run?.policyOf(plan, 'user')).toEqual({
      commandClass: 'read',
      command: 'HGETALL',
      logOrigin: 'user'
    });
    expect(run?.reasons(plan)).toEqual([]);
    expect(run?.change({ ...plan, commands: 3 })).toEqual({
      text: 'HGETALL h',
      command: 'HGETALL',
      commands: 3,
      keyCount: 1
    });
  });

  it("gives a write's policy, its reasons with labels and its review text", async () => {
    const write = run?.plan('del a "\\xff"', { database: '0', caller: 'user' });
    if (!write) throw new Error('no plan');
    expect(write.facts).toEqual({ commandClass: 'write', command: 'DEL', destructive: true });
    expect(run?.policyOf(write, 'user', 2, true)).toEqual({
      commandClass: 'write',
      command: 'DEL',
      logOrigin: 'user',
      requestRevision: 2,
      destructive: true,
      reviewed: true
    });
    // The route's word on the server's keys wins over the plan's.
    expect(run?.policyOf(write, 'user', undefined, undefined, false)).toMatchObject({
      destructive: false,
      reviewed: false
    });
    expect(run?.reasons(write)).toEqual([
      { code: 'del-many', label: 'DEL or UNLINK of more than one key' }
    ]);
    expect(run?.change(write)).toEqual({
      text: 'DEL a "\\xff"',
      command: 'DEL',
      commands: 1,
      keyCount: 2
    });
    // A read has no dynamic reason and reads nothing.
    expect(await run?.dynamicReasons?.(plan, {} as never, '0')).toEqual([]);
  });

  it("reads the server's keys through the deps, on the request's database, and fails closed", async () => {
    const reads: unknown[] = [];
    const [withRead] = redisCommandAdaptersOf(providerRegistry, {
      ...deps,
      read: async (profile, request) => {
        reads.push([profile.id, request.database, request.commands.length]);
        return [{ kind: 'simple', bytes: new TextEncoder().encode('hash') }];
      }
    });
    const rename = withRead?.run?.plan('RENAME a b', {
      database: '5',
      caller: 'user'
    });
    if (!rename) throw new Error('no plan');
    expect(await withRead?.run?.dynamicReasons?.(rename, { id: 'c1' } as never, '5')).toEqual([
      { code: 'rename-existing', label: 'RENAME onto a key that exists' }
    ]);
    expect(reads).toEqual([['c1', 5, 1]]);
    // No read in the deps: the key is not checked, so the user is asked.
    expect(await run?.dynamicReasons?.(rename, { id: 'c1' } as never, '5')).toEqual([
      {
        code: 'not-checked-existing',
        label: 'keys that may exist (not checked)'
      }
    ]);
  });

  it("reads a write's receipt through the deps, and has none without them", () => {
    expect(run?.receiptOf).toBeUndefined();
    const receipt = { submittedDigest: 'assistant', requesterId: 'mcp' };
    const [withReceipts] = redisCommandAdaptersOf(providerRegistry, {
      ...deps,
      receiptOf: (operationId) => (operationId === 'GEN.op-1' ? receipt : null)
    });
    expect(withReceipts?.run?.receiptOf?.('GEN.op-1')).toEqual(receipt);
    expect(withReceipts?.run?.receiptOf?.('GEN.op-2')).toBeNull();
  });

  it('takes the profile and the run from the runtime', async () => {
    expect(await run?.profile('c1')).toEqual({ id: 'c1' } as never);
    expect(await run?.run({} as never)).toEqual({ status: 'success' } as never);
    expect(asked).toEqual(['profile c1', 'run']);
  });
});
