import { describe, expect, it } from 'bun:test';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import type { CommandRunProfile } from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import {
  assistantWriteReasons,
  REDIS_BECAME_PROTECTED_TEXT,
  REDIS_BECAME_READ_ONLY_TEXT,
  REDIS_EDIT_MADE_DESTRUCTIVE_TEXT,
  REDIS_EDIT_WRITES_PROTECTED_TEXT,
  REDIS_EDIT_WRITES_READ_ONLY_TEXT,
  REDIS_KEYS_CHANGED_TEXT,
  REDIS_KEYS_NOT_CHECKED_TEXT,
  REDIS_NOT_CHECKED_HINT,
  redisEditRefusal
} from '@sidecar/providers/redis/assistant/redisAssistantWrite';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { planRedisText } from '@sidecar/providers/redis/run/redisCommandPlan';

/**
 * The rules of an assistant's Redis write: the reasons the tool and the claim read, which never
 * refuse for a failed read, and the claim's refusal of an edit the card did not cover. The adapter
 * is the real one over a scripted `TYPE` read.
 */

const PROFILE: CommandRunProfile = {
  id: 'rd-1',
  providerId: 'redis',
  name: 'Sessions',
  target: {
    connectionId: 'rd-1',
    revision: 3,
    config: { queryTimeoutMs: 7000, accessMode: 'read-write' }
  },
  writeProtection: false
};

const simple = (text: string): RedisReply =>
  ({ kind: 'simple', bytes: new TextEncoder().encode(text) }) as RedisReply;

/** The real adapter's run, with a `TYPE` read that answers `types` in order, or throws. */
function runWith(types: string[] | 'throws') {
  const reads: { database: number; commands: number; signal: boolean }[] = [];
  const [adapter] = redisCommandAdaptersOf(providerRegistry, {
    profile: async () => PROFILE,
    run: async () => ({}) as never,
    read: async (_profile, request, signal) => {
      reads.push({
        database: request.database,
        commands: request.commands.length,
        signal: signal !== undefined
      });
      if (types === 'throws') throw new Error('connect ECONNREFUSED');
      return types.map(simple);
    }
  });
  const run = adapter?.run;
  if (!run) throw new Error('no run');
  return { run, reads };
}

const planOf = (text: string) => planRedisText(text);
const L = REDIS_REVIEW_LABELS;

describe('assistantWriteReasons', () => {
  it('gives each reason the arguments say, with no read of the keys', async () => {
    const cases: [string, string][] = [
      ['DEL a b', L['del-many']],
      ['UNLINK a b c', L['del-many']],
      ['LTRIM l 0 9', L.ltrim],
      ['XTRIM s MAXLEN 10', L.xtrim],
      ['ZREMRANGEBYRANK z 0 1', L.zremrange],
      ['XGROUP DESTROY s g', L['xgroup-destroy']],
      ['XSETID s 1-1', L.xsetid],
      ['RESTORE k 0 v REPLACE', L['restore-replace']],
      ['JSON.DEL k', L['json-root']]
    ];
    for (const [text, label] of cases) {
      const { run, reads } = runWith([]);
      expect(await assistantWriteReasons(run, planOf(text), PROFILE, '0'), text).toEqual({
        labels: [label],
        destructive: true
      });
      expect(reads, text).toEqual([]);
    }
  });

  it('reads the type of a candidate key: a SET over a string or no key is plain, over a hash it is not', async () => {
    const none = runWith(['none']);
    expect(await assistantWriteReasons(none.run, planOf('SET k v'), PROFILE, '4')).toEqual({
      labels: [],
      destructive: false
    });
    // One pipeline on the request's database, under a bound.
    expect(none.reads).toEqual([{ database: 4, commands: 1, signal: true }]);
    const string = runWith(['string']);
    expect(await assistantWriteReasons(string.run, planOf('SET k v'), PROFILE, '0')).toEqual({
      labels: [],
      destructive: false
    });
    const hash = runWith(['hash']);
    expect(await assistantWriteReasons(hash.run, planOf('SET k v'), PROFILE, '0')).toEqual({
      labels: [L['set-other-type']],
      destructive: true
    });
    const rename = runWith(['string']);
    expect(await assistantWriteReasons(rename.run, planOf('RENAME a b'), PROFILE, '0')).toEqual({
      labels: [L['rename-existing']],
      destructive: true
    });
  });

  it('keeps a static reason beside a dynamic one, each once', async () => {
    const { run } = runWith(['hash']);
    const block = planOf('MULTI\nDEL a b\nSET k v\nSET k w\nEXEC');
    expect(await assistantWriteReasons(run, block, PROFILE, '0')).toEqual({
      labels: [L['del-many'], L['set-other-type']],
      destructive: true
    });
  });

  it('a read that throws, or a password that is not saved, gives keys not checked and never throws', async () => {
    const failed = runWith('throws');
    expect(await assistantWriteReasons(failed.run, planOf('SET k v'), PROFILE, '0')).toEqual({
      labels: [REDIS_NOT_CHECKED_HINT],
      destructive: true
    });
    const locked = runWith(['none']);
    const password = Promise.reject(new PasswordRequiredError('rd-1'));
    expect(await assistantWriteReasons(locked.run, planOf('SET k v'), password, '0')).toEqual({
      labels: [REDIS_NOT_CHECKED_HINT],
      destructive: true
    });
    expect(locked.reads).toEqual([]);
    // A write with no key to check stays plain when the profile fails.
    const incr = Promise.reject(new PasswordRequiredError('rd-1'));
    expect(await assistantWriteReasons(locked.run, planOf('INCR n'), incr, '0')).toEqual({
      labels: [],
      destructive: false
    });
    // A static reason stays beside it.
    expect(
      await assistantWriteReasons(failed.run, planOf('MULTI\nDEL a b\nSET k v\nEXEC'), PROFILE, '0')
    ).toEqual({ labels: [L['del-many'], REDIS_NOT_CHECKED_HINT], destructive: true });
  });

  it('more than 64 keys are not checked, with no read', async () => {
    const { run, reads } = runWith([]);
    const pairs = Array.from({ length: 65 }, (_, i) => `k${i} v`).join(' ');
    expect(await assistantWriteReasons(run, planOf(`MSET ${pairs}`), PROFILE, '0')).toEqual({
      labels: [REDIS_NOT_CHECKED_HINT],
      destructive: true
    });
    expect(reads).toEqual([]);
  });

  it('a read has no reason and reads nothing', async () => {
    const { run, reads } = runWith(['hash']);
    expect(await assistantWriteReasons(run, planOf('GET k'), PROFILE, '0')).toEqual({
      labels: [],
      destructive: false
    });
    expect(reads).toEqual([]);
  });
});

describe('redisEditRefusal', () => {
  const readCard = { risk: 'write' as const };
  const delCard = { risk: 'destructive' as const, destructiveHints: [L['del-many']] };
  const notCheckedCard = {
    risk: 'destructive' as const,
    destructiveHints: [REDIS_NOT_CHECKED_HINT]
  };
  const protectedProfile = { ...PROFILE, writeProtection: true };
  const readOnly = {
    ...PROFILE,
    target: { ...PROFILE.target, config: { ...PROFILE.target.config, accessMode: 'read-only' } }
  } as CommandRunProfile;

  it('a read passes anywhere; a plain write passes on a read card', () => {
    expect(redisEditRefusal(planOf('GET k'), [], readCard, readOnly)).toBeUndefined();
    expect(redisEditRefusal(planOf('SET k v'), [], readCard, PROFILE)).toBeUndefined();
  });

  it('refuses a write on a read-only profile', () => {
    expect(redisEditRefusal(planOf('SET k v'), [], readCard, readOnly)).toBe(
      REDIS_EDIT_WRITES_READ_ONLY_TEXT
    );
  });

  it('a destructive edit needs a destructive card that shows each of its reasons', () => {
    const del = planOf('DEL a b');
    expect(redisEditRefusal(del, [L['del-many']], readCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
    expect(redisEditRefusal(del, [L['del-many']], delCard, PROFILE)).toBeUndefined();
    // A DEL card does not cover a ZREMRANGEBYRANK or an LTRIM.
    expect(redisEditRefusal(planOf('ZREMRANGEBYRANK z 0 1'), [L.zremrange], delCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
    expect(redisEditRefusal(planOf('LTRIM l 0 0'), [L.ltrim], delCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
    // A write destructive by the server's keys alone needs it too.
    expect(redisEditRefusal(planOf('SET k v'), [L['set-other-type']], readCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
  });

  it('a card with keys not checked covers the four reasons the keys give, and no other', () => {
    for (const code of [
      'rename-existing',
      'mset-existing',
      'store-existing',
      'set-other-type'
    ] as const) {
      expect(
        redisEditRefusal(planOf('SET k v'), [L[code]], notCheckedCard, PROFILE),
        code
      ).toBeUndefined();
    }
    expect(redisEditRefusal(planOf('LTRIM l 0 0'), [L.ltrim], notCheckedCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
    // The edit's own keys not checked must be on the card.
    expect(redisEditRefusal(planOf('SET k v'), [REDIS_NOT_CHECKED_HINT], delCard, PROFILE)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
  });

  it('a write on a protected profile needs the card with the notice', () => {
    expect(redisEditRefusal(planOf('SET k v'), [], readCard, protectedProfile)).toBe(
      REDIS_EDIT_WRITES_PROTECTED_TEXT
    );
    const notice = {
      ...readCard,
      writeProtection: { connectionName: 'Sessions', target: '0', scope: 'database' as const }
    };
    expect(redisEditRefusal(planOf('SET k v'), [], notice, protectedProfile)).toBeUndefined();
    // A read needs no notice.
    expect(redisEditRefusal(planOf('GET k'), [], readCard, protectedProfile)).toBeUndefined();
  });

  it('an unedited text names the change on the server or the profile, not an edit', () => {
    const set = planOf('SET k v');
    expect(redisEditRefusal(set, [L['set-other-type']], readCard, PROFILE, false)).toBe(
      REDIS_KEYS_CHANGED_TEXT
    );
    expect(redisEditRefusal(set, [REDIS_NOT_CHECKED_HINT], readCard, PROFILE, false)).toBe(
      REDIS_KEYS_NOT_CHECKED_TEXT
    );
    // A key-dependent reason and keys not checked together: the keys changed.
    expect(
      redisEditRefusal(set, [L['set-other-type'], REDIS_NOT_CHECKED_HINT], delCard, PROFILE, false)
    ).toBe(REDIS_KEYS_CHANGED_TEXT);
    expect(redisEditRefusal(set, [], readCard, protectedProfile, false)).toBe(
      REDIS_BECAME_PROTECTED_TEXT
    );
    expect(redisEditRefusal(set, [], readCard, readOnly, false)).toBe(REDIS_BECAME_READ_ONLY_TEXT);
    // What the card covers still passes, edited or not.
    expect(redisEditRefusal(planOf('DEL a b'), [L['del-many']], delCard, PROFILE, false)).toBe(
      undefined
    );
    // An edit keeps its own words.
    expect(redisEditRefusal(set, [L['set-other-type']], readCard, PROFILE, true)).toBe(
      REDIS_EDIT_MADE_DESTRUCTIVE_TEXT
    );
  });
});
