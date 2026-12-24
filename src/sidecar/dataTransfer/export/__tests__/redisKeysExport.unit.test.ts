import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RD_EXPORT } from '@shared/providers/redis/redisLimits';
import {
  endText,
  partNotRemovedText,
  seenCostOf
} from '@sidecar/dataTransfer/export/redisKeysExport';
import {
  createRedisKeysExportRouter,
  NOT_REDIS_TEXT
} from '@sidecar/dataTransfer/export/redisKeysExportRouter';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { logger } from '@sidecar/platform/logger';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The route and the operation of Export keys with a fake connection: another engine is refused,
 * and a server error that echoes the password or the pattern reaches no toast, no operation, no
 * log row, no app log and no file. The live export is in
 * `tests/integration/providers/redis/redisKeysExport.integration.test.ts`.
 */

const enc = (text: string) => new TextEncoder().encode(text);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-rd-export-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function harness(
  opts: {
    providerId?: string;
    storeResultDocs?: 'off' | null;
    answer?: (name: string) => RedisReply;
    /** As `answer`, with the command's arguments. */
    answerArgs?: (name: string, args: unknown[]) => RedisReply;
    now?: () => number;
    rename?: (from: string, to: string) => Promise<void>;
    removePart?: (filePath: string, operationId: string) => Promise<boolean>;
    seenKeyBytes?: number;
  } = {}
) {
  const operationsModel = new OperationsModel();
  const finished: { operationId: string; fields: Record<string, unknown> }[] = [];
  const looked: string[] = [];
  const redeemed: string[] = [];
  const released: number[] = [];
  const answer = opts.answer ?? (() => ({ kind: 'null' }) as RedisReply);
  const router = createRedisKeysExportRouter({
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.rename ? { rename: opts.rename } : {}),
    ...(opts.removePart ? { removePart: opts.removePart } : {}),
    ...(opts.seenKeyBytes ? { seenKeyBytes: opts.seenKeyBytes } : {}),
    operationsModel,
    operationLogsModel: {
      owner: {
        begin: () => {},
        finish: async (operationId: string, fields: Record<string, unknown>) => {
          finished.push({ operationId, fields });
        }
      }
    } as never,
    connections: {
      lease: async () => ({
        connection: {
          hello: { server: 'redis', version: '7.4.1' },
          pipeline: async (commands: unknown[][]) =>
            commands.map((args) =>
              opts.answerArgs
                ? opts.answerArgs(String(args[0]).toUpperCase(), args)
                : answer(String(args[0]).toUpperCase())
            )
        },
        release: () => released.push(1)
      })
    } as never,
    dialogGrants: {
      redeem: (grant: string) => {
        redeemed.push(grant);
        return join(dir, 'keys.jsonl');
      }
    },
    providerOf: async (id) => {
      looked.push(id);
      return opts.providerId ?? 'redis';
    },
    runProfile: async (id) =>
      ({
        id,
        providerId: 'redis',
        name: 'Sessions',
        target: {
          connectionId: id,
          revision: 1,
          config: { scanCount: 500 },
          password: 'hunter2',
          sshPassword: undefined
        },
        storeResultDocs: opts.storeResultDocs ?? null,
        writeProtection: null
      }) as never
  });
  const caller = createCallerFactory(router)({});
  async function ended(operationId: string) {
    for (let i = 0; i < 500; i++) {
      const row = finished.find((entry) => entry.operationId === operationId);
      if (row) return row.fields;
      await Bun.sleep(10);
    }
    throw new Error(`${operationId} did not end`);
  }
  return { caller, operationsModel, ended, looked, redeemed, released };
}

const request = (pattern = '*') => ({
  connectionId: 'r1',
  database: 0,
  pattern,
  grant: 'g1',
  operationId: `op-${Math.random().toString(36).slice(2, 8)}`,
  source: 'sidebar' as const
});

describe('the Export keys route', () => {
  it('another engine is refused before the grant; a bad pattern, type or limit never starts', async () => {
    const h = harness({ providerId: 'postgresql' });
    const error = await rejection(h.caller.exportKeys(request()));
    expect(error).toMatchObject({ code: 'NOT_FOUND', message: NOT_REDIS_TEXT });
    expect(h.redeemed).toEqual([]);
    const ok = harness();
    for (const bad of [
      { pattern: 'x'.repeat(4097) },
      { type: 'a b' },
      { maxKeys: 0 },
      { maxKeys: 1_000_001 },
      { database: 65_536 }
    ]) {
      expect(await rejection(ok.caller.exportKeys({ ...request(), ...bad }))).toMatchObject({
        code: 'BAD_REQUEST'
      });
    }
    expect(ok.looked).toEqual([]);
  });
});

describe('a server error that echoes a secret', () => {
  const echo = (name: string): RedisReply =>
    name === 'SCAN'
      ? {
          kind: 'error',
          // Redis quotes what it echoes; `hideSecrets` hides a short plain word only quoted.
          bytes: enc("ERR syntax error near 'user:tok-s3cret*' for user with password 'hunter2'")
        }
      : { kind: 'null' };

  it('reaches no operation, log row, app log or file, and the part file goes', async () => {
    const appLog = spyOn(logger, 'error');
    try {
      const h = harness({ answer: echo });
      const input = request('user:tok-s3cret*');
      await h.caller.exportKeys(input);
      const fields = await h.ended(input.operationId);
      const seen = JSON.stringify([
        fields,
        h.operationsModel.getAll().find((operation) => operation.id === input.operationId),
        appLog.mock.calls
      ]);
      expect(seen).toContain('syntax error');
      expect(seen).not.toContain('hunter2');
      expect(seen).not.toContain('tok-s3cret');
      // The connection went back, and no part file stays.
      expect(h.released.length).toBeGreaterThan(0);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      appLog.mockRestore();
    }
  });

  it('a profile that keeps no result data logs the code only', async () => {
    const h = harness({ answer: echo, storeResultDocs: 'off' });
    const input = request('user:tok-s3cret*');
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({
      error: { code: 'OPERATION_FAILED', message: 'The export of keys failed (ERR).' }
    });
  });

  it('a failed export leaves a file at the chosen name as it was', async () => {
    const before = join(dir, 'keys.jsonl');
    writeFileSync(before, 'the old export\n');
    const h = harness({ answer: echo });
    const input = request();
    await h.caller.exportKeys(input);
    await h.ended(input.operationId);
    expect(existsSync(before)).toBe(true);
    expect(readdirSync(dir)).toEqual(['keys.jsonl']);
  });
});

describe('the rename is the commit point', () => {
  /** A database with no key: one SCAN call reaches cursor 0. */
  const empty = (name: string): RedisReply =>
    name === 'SCAN'
      ? {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc('0') },
            { kind: 'array', items: [] }
          ]
        }
      : { kind: 'null' };
  const chosen = () => join(dir, 'keys.jsonl');

  it('a Stop during the rename over an old file is refused: the export is done with the new file', async () => {
    writeFileSync(chosen(), 'the old export\n');
    let operationId = '';
    let model: OperationsModel | undefined;
    const asked: unknown[] = [];
    const h = harness({
      answer: empty,
      // The user's Stop comes while the whole part file takes its name.
      rename: async (from, to) => {
        asked.push(model?.requestCancel(operationId));
        // A disconnect's sweep in the same moment leaves it to run too.
        model?.stopByConnectionId('r1');
        await rename(from, to);
      }
    });
    model = h.operationsModel;
    const input = request();
    operationId = input.operationId;
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    expect(asked).toEqual([{ stopped: false, notCancellable: true }]);
    expect(readdirSync(dir)).toEqual(['keys.jsonl']);
    const lines = readFileSync(chosen(), 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0] as string)).toMatchObject({ monghoulRedisKeys: 1 });
    expect(JSON.parse(lines.at(-1) as string)).toMatchObject({ summary: { ended: 'complete' } });
  });

  it('a Stop before the rename removes the part file and leaves the old file as it was', async () => {
    writeFileSync(chosen(), 'the old export\n');
    let operationId = '';
    let model: OperationsModel | undefined;
    const renamed: string[] = [];
    const h = harness({
      // The Stop comes during the scan, before the file is whole.
      answer: (name) => {
        if (name === 'SCAN') model?.requestCancel(operationId);
        return empty(name);
      },
      rename: async (from, to) => {
        renamed.push(to);
        await rename(from, to);
      }
    });
    model = h.operationsModel;
    const input = request();
    operationId = input.operationId;
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'cancelled' });
    expect(renamed).toEqual([]);
    expect(readdirSync(dir)).toEqual(['keys.jsonl']);
    expect(readFileSync(chosen(), 'utf8')).toBe('the old export\n');
  });

  it('a part file that cannot be deleted is named to the user in a toast', async () => {
    const toasts: unknown[] = [];
    const stop = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push(event.payload);
    });
    try {
      let operationId = '';
      let model: OperationsModel | undefined;
      const tried: string[] = [];
      const h = harness({
        answer: (name) => {
          if (name === 'SCAN') model?.requestCancel(operationId);
          return empty(name);
        },
        removePart: async (filePath) => {
          tried.push(filePath);
          return false;
        }
      });
      model = h.operationsModel;
      const input = request();
      operationId = input.operationId;
      await h.caller.exportKeys(input);
      expect(await h.ended(input.operationId)).toMatchObject({ state: 'cancelled' });
      for (let i = 0; i < 100 && toasts.length < 2; i++) await Bun.sleep(10);
      expect(tried).toHaveLength(1);
      expect(toasts).toContainEqual({
        message: partNotRemovedText(tried[0] as string),
        level: 'error'
      });
    } finally {
      stop();
    }
  });
});

describe('the header', () => {
  it("names the JSON module's type json, as each key line does", async () => {
    const answer = (name: string): RedisReply =>
      name === 'SCAN'
        ? {
            kind: 'array',
            items: [
              { kind: 'bulk', bytes: enc('0') },
              { kind: 'array', items: [] }
            ]
          }
        : { kind: 'null' };
    const h = harness({ answer });
    const input = { ...request('doc:*'), type: 'ReJSON-RL' };
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    const [header] = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(header as string)).toMatchObject({ pattern: 'doc:*', type: 'json' });
  });
});

describe('the 4 hour limit', () => {
  it('ends with a whole file that says time, and gives the connection back', async () => {
    let clock = 0;
    let typeCalls = 0;
    const answer = (name: string): RedisReply => {
      if (name === 'SCAN') {
        return {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc('0') },
            {
              kind: 'array',
              items: ['a', 'b', 'c'].map((key) => ({ kind: 'bulk', bytes: enc(key) }) as RedisReply)
            }
          ]
        };
      }
      if (name === 'TYPE') {
        typeCalls++;
        return { kind: 'simple', bytes: enc('string') };
      }
      if (name === 'PTTL') return { kind: 'integer', text: '-1' };
      if (name === 'STRLEN') return { kind: 'integer', text: '1' };
      if (name === 'GET') {
        // The first key's value comes past the 4 hours: the next key's walk stops.
        clock = 5 * 60 * 60 * 1000;
        return { kind: 'bulk', bytes: enc('v') };
      }
      return { kind: 'null' };
    };
    const h = harness({ answer, now: () => clock });
    const input = request();
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[2] as string)).toEqual({
      summary: {
        keys: 1,
        skipped: { otherType: 0, gone: 0, changed: 0, denied: 0, tooLarge: 0 },
        ended: 'time'
      }
    });
    expect(typeCalls).toBeGreaterThan(0);
    expect(h.released.length).toBeGreaterThan(0);
  });

  it('a key whose walk passes the limit is left out, and the file still ends whole', async () => {
    let clock = 0;
    let pages = 0;
    const answer = (name: string): RedisReply => {
      if (name === 'SCAN') {
        return {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc('0') },
            { kind: 'array', items: [{ kind: 'bulk', bytes: enc('queue') }] }
          ]
        };
      }
      if (name === 'TYPE') return { kind: 'simple', bytes: enc('list') };
      if (name === 'PTTL') return { kind: 'integer', text: '-1' };
      if (name === 'LRANGE') {
        pages++;
        // The first full page of 500 comes past the 4 hours: the list's next page never goes out.
        if (pages === 1) clock = 5 * 60 * 60 * 1000;
        const count = pages === 1 ? 500 : 1;
        return {
          kind: 'array',
          items: Array.from(
            { length: count },
            () => ({ kind: 'bulk', bytes: enc('x') }) as RedisReply
          )
        };
      }
      return { kind: 'null' };
    };
    const h = harness({ answer, now: () => clock });
    const input = request();
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    expect(pages).toBe(1);
    const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] as string)).toMatchObject({ summary: { keys: 0, ended: 'time' } });
  });
});

describe('the scan across actions', () => {
  it('a key that a later scan action sends again is written once', async () => {
    let calls = 0;
    // 250 SCAN calls each send `k`; an action ends at 200 calls, so the second sends it again.
    const answer = (name: string): RedisReply => {
      if (name === 'SCAN') {
        calls++;
        return {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc(calls >= 250 ? '0' : String(calls)) },
            { kind: 'array', items: [{ kind: 'bulk', bytes: enc('k') }] }
          ]
        };
      }
      if (name === 'TYPE') return { kind: 'simple', bytes: enc('string') };
      if (name === 'PTTL') return { kind: 'integer', text: '-1' };
      if (name === 'STRLEN') return { kind: 'integer', text: '1' };
      if (name === 'GET') return { kind: 'bulk', bytes: enc('v') };
      return { kind: 'null' };
    };
    const h = harness({ answer });
    const input = request();
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    expect(calls).toBe(250);
    const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[1] as string)).toMatchObject({
      key: { text: 'k' },
      value: { text: 'v' }
    });
    expect(JSON.parse(lines[2] as string)).toMatchObject({
      summary: { keys: 1, ended: 'complete' }
    });
  });
});

describe('Max keys and the keys seen', () => {
  /**
   * A server of `count` keys, two a SCAN call. Its cursor reaches 0 one call after the last key,
   * as a real cursor can, and each call takes 3 s, so each scan action of the export is one call.
   */
  const keysServer = (count: number) => {
    const scans: string[] = [];
    let clock = 0;
    const names = 'abcdefgh'.slice(0, count).split('');
    const answer = (name: string, args: unknown[]): RedisReply => {
      if (name === 'SCAN') {
        clock += 3_000;
        const at = Number(String(args[1]));
        scans.push(String(at));
        const next = at + 2 > names.length ? '0' : String(at + 2);
        return {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc(next) },
            {
              kind: 'array',
              items: names
                .slice(at, at + 2)
                .map((key) => ({ kind: 'bulk', bytes: enc(key) }) as RedisReply)
            }
          ]
        };
      }
      if (name === 'TYPE') return { kind: 'simple', bytes: enc('string') };
      if (name === 'PTTL') return { kind: 'integer', text: '-1' };
      if (name === 'STRLEN') return { kind: 'integer', text: '1' };
      if (name === 'GET') return { kind: 'bulk', bytes: enc('v') };
      return { kind: 'null' };
    };
    return { answer, scans, now: () => clock };
  };

  async function summaryOf(count: number, maxKeys: number) {
    const server = keysServer(count);
    const h = harness({ answerArgs: server.answer, now: server.now });
    const input = { ...request(), maxKeys };
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    rmSync(join(dir, 'keys.jsonl'));
    return { summary: JSON.parse(lines.at(-1) as string).summary, scans: server.scans };
  }

  it('the limit stops an export only when another key matches', async () => {
    // Four of five keys: the next scan action finds the fifth key, so the limit stopped it.
    const part = await summaryOf(5, 4);
    expect(part.summary).toMatchObject({ keys: 4, ended: 'keyLimit' });
    expect(part.scans).toEqual(['0', '2', '4']);
    // Four of four keys, written at a cursor that is not 0 yet: the next action reaches cursor 0
    // with no other key, so the file is whole.
    const all = await summaryOf(4, 4);
    expect(all.summary).toMatchObject({ keys: 4, ended: 'complete' });
    expect(all.scans).toEqual(['0', '2', '4']);
  });

  it('a scan after the limit that finds no new key and no end is not complete', async () => {
    // Four keys, then a page that sends an old key again with a cursor that goes on: the extra
    // scan action is one call (3 s each), so it ends with no answer.
    const scans: string[] = [];
    let clock = 0;
    const names = ['a', 'b', 'c', 'd'];
    const answerArgs = (name: string, args: unknown[]): RedisReply => {
      if (name === 'SCAN') {
        clock += 3_000;
        const at = Number(String(args[1]));
        scans.push(String(at));
        const page = at < 4 ? names.slice(at, at + 2) : ['a'];
        return {
          kind: 'array',
          items: [
            { kind: 'bulk', bytes: enc(String(at + 2)) },
            {
              kind: 'array',
              items: page.map((key) => ({ kind: 'bulk', bytes: enc(key) }) as RedisReply)
            }
          ]
        };
      }
      if (name === 'TYPE') return { kind: 'simple', bytes: enc('string') };
      if (name === 'PTTL') return { kind: 'integer', text: '-1' };
      if (name === 'STRLEN') return { kind: 'integer', text: '1' };
      if (name === 'GET') return { kind: 'bulk', bytes: enc('v') };
      return { kind: 'null' };
    };
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push((event.payload as { message: string }).message);
    });
    const h = harness({ answerArgs, now: () => clock });
    const input = { ...request(), maxKeys: 4 };
    await h.caller.exportKeys(input);
    expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
    unsubscribe();
    const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(lines.at(-1) as string).summary).toMatchObject({
      keys: 4,
      ended: 'keyLimit'
    });
    expect(scans).toEqual(['0', '2', '4']);
    expect(toasts).toContain(
      `Exported 4 keys from db0 to keys.jsonl. It stopped at the limit of 4 keys. More keys may match.`
    );
  });

  it('the bound of the keys seen is checked before each key goes in, also on the last page', async () => {
    /** An export of `count` keys under a bound of `fit` keys seen; the key b is not readable. */
    async function boundedBy(count: number, fit: number) {
      const server = keysServer(count);
      const answerArgs = (name: string, args: unknown[]): RedisReply =>
        name === 'TYPE' && Buffer.from(args[1] as Uint8Array).toString() === 'b'
          ? { kind: 'error', bytes: enc('NOPERM this user has no permissions to access the key') }
          : server.answer(name, args);
      const h = harness({ answerArgs, now: server.now, seenKeyBytes: fit * seenCostOf('YQ==') });
      const input = request();
      await h.caller.exportKeys(input);
      expect(await h.ended(input.operationId)).toMatchObject({ state: 'success' });
      const lines = readFileSync(join(dir, 'keys.jsonl'), 'utf8').trim().split('\n');
      rmSync(join(dir, 'keys.jsonl'));
      const written = lines
        .slice(1, -1)
        .map((line) => Buffer.from(JSON.parse(line).key.text ?? '').toString());
      return { summary: JSON.parse(lines.at(-1) as string).summary, written };
    }
    // Three keys fit: a, the skipped b and c. The fourth, d, is not read, though its page came.
    const middle = await boundedBy(5, 3);
    expect(middle.written).toEqual(['a', 'c']);
    expect(middle.summary).toMatchObject({ keys: 2, ended: 'seenLimit', skipped: { denied: 1 } });
    // The last page, at cursor 0, holds a key that does not fit: the file says the limit, not
    // complete.
    const last = await boundedBy(3, 2);
    expect(last.written).toEqual(['a']);
    expect(last.summary).toMatchObject({ keys: 1, ended: 'seenLimit', skipped: { denied: 1 } });
    // Every key fits: complete.
    const all = await boundedBy(3, 3);
    expect(all.summary).toMatchObject({ keys: 2, ended: 'complete' });
  });

  it('a key seen costs its name and its entry, so short keys are bounded by count too', () => {
    expect(seenCostOf('YQ==')).toBe(4 + RD_EXPORT.seenEntryBytes);
    // One-byte keys that answer NOPERM: about 2 million fit, where 64 MiB of names held 67 million.
    expect(Math.floor(RD_EXPORT.seenKeyBytes / seenCostOf('YQ=='))).toBeLessThan(2_100_000);
    // A million keys of 30 bytes still fit under the bound.
    expect(1_000_000 * seenCostOf('x'.repeat(40))).toBeLessThan(RD_EXPORT.seenKeyBytes);
  });
});

describe('the end toast', () => {
  const skipped = { otherType: 0, gone: 0, changed: 0, denied: 0, tooLarge: 0 };
  it('names the count, the database and the file, and why it ended early', () => {
    expect(endText(3, { keys: 12_300, skipped, ended: 'complete' }, 'keys.jsonl')).toBe(
      'Exported 12,300 keys from db3 to keys.jsonl.'
    );
    expect(endText(0, { keys: 1, skipped, ended: 'keyLimit' }, 'k.jsonl')).toBe(
      'Exported 1 key from db0 to k.jsonl. It stopped at the limit of 1,000,000 keys.'
    );
    // The user's Max keys, and the memory limit of the keys seen, in their own words.
    expect(endText(0, { keys: 1, skipped, ended: 'keyLimit' }, 'k.jsonl', undefined, 1)).toBe(
      'Exported 1 key from db0 to k.jsonl. It stopped at the limit of 1 key.'
    );
    // The scan after the limit found no other key and did not reach its end.
    expect(endText(0, { keys: 4, skipped, ended: 'keyLimit' }, 'k.jsonl', undefined, 4, true)).toBe(
      'Exported 4 keys from db0 to k.jsonl. It stopped at the limit of 4 keys. More keys may match.'
    );
    expect(endText(0, { keys: 9, skipped, ended: 'seenLimit' }, 'k.jsonl')).toBe(
      'Exported 9 keys from db0 to k.jsonl. It stopped at the memory limit for the key names it holds.'
    );
    expect(
      endText(0, { keys: 5, skipped: { ...skipped, otherType: 2 }, ended: 'time' }, 'k.jsonl')
    ).toBe(
      'Exported 5 keys from db0 to k.jsonl. It stopped at the time limit of 4 hours. 2 keys skipped: 2 of a type Export keys does not write.'
    );
  });

  it('a pattern that matched nothing says so, with the type when one was chosen', () => {
    expect(endText(0, { keys: 0, skipped, ended: 'complete' }, 'k.jsonl')).toBe(
      'No key matched the pattern. The file holds no keys.'
    );
    expect(endText(0, { keys: 0, skipped, ended: 'complete' }, 'k.jsonl', 'hash')).toBe(
      'No key of type hash matched the pattern. The file holds no keys.'
    );
  });

  it('keys that matched and were all left out say so, not "no key matched"', () => {
    expect(
      endText(0, { keys: 0, skipped: { ...skipped, denied: 40 }, ended: 'complete' }, 'k.jsonl')
    ).toBe('Exported 0 keys from db0 to k.jsonl. 40 keys skipped: 40 not readable by this user.');
  });
});
