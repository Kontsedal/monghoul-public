import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import type { ProviderRegistry } from '@sidecar/providers/providerRegistry';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';
import {
  checkPlanAgainstServer,
  planRedisText
} from '@sidecar/providers/redis/run/redisCommandPlan';
import type { RedisServerCommands } from '@sidecar/providers/redis/run/redisServerCommands';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The plan of a console text: one command, or one MULTI block, the block's class, the shapes a
 * block refuses, a bad line named by its number only, the server's check of
 * each command, and the adapter's plan.
 */

/** The reason of the refusal `run` throws, and its words. */
function refusalOf(run: () => unknown): { reason: string; message: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof StatementNotSupportedError) {
      return { reason: error.reason, message: error.message };
    }
    throw error;
  }
  throw new Error('no refusal');
}

describe('planRedisText', () => {
  it('plans one command with its class and name, and refuses two', () => {
    expect(planRedisText('get k')).toEqual({
      text: 'get k',
      commands: 1,
      facts: { commandClass: 'read', command: 'GET', destructive: false }
    });
    expect(planRedisText('\n  HGETALL k\n\n')).toMatchObject({ commands: 1 });
    expect(refusalOf(() => planRedisText('GET a\nGET b'))).toEqual({
      reason: 'several-commands',
      message: 'Run one command at a time, or put them in a MULTI ... EXEC block.'
    });
    expect(refusalOf(() => planRedisText('  \n')).reason).toBe('no-command');
  });

  it('plans a write with its class', () => {
    expect(planRedisText('SET k v').facts).toMatchObject({ commandClass: 'write' });
  });

  it('marks a write destructive by its arguments alone, a block by any of its commands', () => {
    expect(planRedisText('DEL a b').facts.destructive).toBe(true);
    expect(planRedisText('DEL a').facts.destructive).toBe(false);
    // RENAME's target is the server's to check: the route reads it.
    expect(planRedisText('RENAME a b').facts.destructive).toBe(false);
    expect(planRedisText('MULTI\nSET a 1\nLTRIM l 0 1\nEXEC').facts).toEqual({
      commandClass: 'write',
      command: 'MULTI',
      destructive: true
    });
    // A read is never destructive, whatever its words.
    expect(planRedisText('LRANGE l 0 1').facts.destructive).toBe(false);
  });

  it('names a bad line by its number, never its text', () => {
    const { reason, message } = refusalOf(() => planRedisText('GET a\nAUTH "hunter2'));
    expect(reason).toBe('syntax');
    expect(message).toBe('Line 2: This quote is not closed.');
  });

  it('plans a MULTI block as one unit with the highest class of its commands', () => {
    expect(planRedisText('MULTI\nGET a\nGET b\nEXEC')).toEqual({
      text: 'MULTI\nGET a\nGET b\nEXEC',
      commands: 4,
      facts: { commandClass: 'read', command: 'MULTI', destructive: false }
    });
    expect(planRedisText('multi\nGET a\nSET b 1\nexec').facts.commandClass).toBe('write');
  });

  it('refuses each wrong shape of a block', () => {
    const shapes = [
      'MULTI\nGET a',
      'GET a\nEXEC',
      'MULTI x\nGET a\nEXEC',
      'MULTI\nGET a\nEXEC x',
      'MULTI\nMULTI\nGET a\nEXEC',
      'MULTI\nGET a\nEXEC\nGET b',
      'MULTI',
      'EXEC'
    ];
    for (const text of shapes) {
      const reason = refusalOf(() => planRedisText(text)).reason;
      expect(['multi-shape', 'several-commands'], text).toContain(reason);
    }
    expect(refusalOf(() => planRedisText('MULTI\nEXEC'))).toEqual({
      reason: 'multi-shape',
      message: 'The block has no command.'
    });
    // A refused or blocking command refuses the block.
    expect(refusalOf(() => planRedisText('MULTI\nKEYS *\nEXEC')).reason).toBe('keys-blocks');
    expect(refusalOf(() => planRedisText('MULTI\nDISCARD\nEXEC')).reason).toBe('watch');
    expect(refusalOf(() => planRedisText('MULTI\nBLPOP a 0\nEXEC')).reason).toBe(
      'blocking-in-multi'
    );
    expect(refusalOf(() => planRedisText('MULTI\nXREAD BLOCK 0 STREAMS s 0\nEXEC')).reason).toBe(
      'blocking-in-multi'
    );
    // XREAD with no BLOCK does not wait, so it runs in a block.
    expect(planRedisText('MULTI\nXREAD STREAMS s 0\nEXEC').facts.command).toBe('MULTI');
  });
});

describe('checkPlanAgainstServer', () => {
  const snapshot = (server: string) =>
    new Map(
      (
        JSON.parse(
          readFileSync(
            join(REPO_ROOT, 'tests/fixtures/redis', `command-snapshot-${server}.json`),
            'utf8'
          )
        ) as { name: string; flags: string[]; categories: string[] }[]
      ).map((entry) => [
        entry.name,
        { flags: new Set(entry.flags), categories: new Set(entry.categories) }
      ])
    ) as RedisServerCommands;

  it('refuses a command the server does not know; passes one it knows; with no list the table decides', () => {
    expect(checkPlanAgainstServer('VCARD k', snapshot('redis74'))?.reason).toBe('server-unknown');
    expect(checkPlanAgainstServer('VCARD k', snapshot('redis8'))).toBeNull();
    expect(checkPlanAgainstServer('HGETDEL h FIELDS 1 f', snapshot('redis74'))?.reason).toBe(
      'server-unknown'
    );
    expect(checkPlanAgainstServer('VCARD k', null)).toBeNull();
  });

  it('checks each command of a block, with the block context', () => {
    const server = new Map(snapshot('redis8'));
    server.set('get', { flags: new Set(['readonly', 'no_multi']), categories: new Set() });
    expect(checkPlanAgainstServer('MULTI\nGET a\nEXEC', server)?.reason).toBe('no-multi');
    expect(checkPlanAgainstServer('GET a', server)).toBeNull();
  });
});

describe("the adapter's plan", () => {
  it("Redis's adapter plans with the table", () => {
    const registry = { has: () => true } as unknown as ProviderRegistry;
    const run = { profile: async () => ({}) as never, run: async () => ({}) as never };
    const [adapter] = redisCommandAdaptersOf(registry, run);
    const plan = adapter?.run?.plan;
    expect(plan).toBeDefined();
    expect(refusalOf(() => plan?.('KEYS *', { database: '0', caller: 'user' })).reason).toBe(
      'keys-blocks'
    );
    expect(plan?.('GET k', { database: '0', caller: 'mcp' }).facts.command).toBe('GET');
  });
});
