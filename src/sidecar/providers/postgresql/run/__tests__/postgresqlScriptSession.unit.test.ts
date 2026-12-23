import { describe, expect, it } from 'bun:test';
import type {
  HeldLease,
  PostgresqlLease
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { heldLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlScriptSession } from '@sidecar/providers/postgresql/run/postgresqlScriptExecutor';
import type { SqlScriptInput } from '@sidecar/providers/sql/run/sqlScriptRunner';

/** A script's session: one lease for every statement, reset when the script ends. */

function fakeLease(discard: 'ok' | 'fails') {
  const sent: string[] = [];
  const released: boolean[] = [];
  const lease = {
    client: {
      query: async (text: string) => {
        sent.push(text);
        if (discard === 'fails') throw new Error('gone');
        return { rows: [] };
      }
    },
    connectionId: 'p',
    database: 'shop',
    control: async () => undefined,
    release: (reuse: boolean) => released.push(reuse)
  } as unknown as PostgresqlLease;
  return { lease, sent, released };
}

const input = {
  profile: { target: { connectionId: 'p' } },
  request: { database: 'shop' }
} as unknown as SqlScriptInput;

describe('postgresqlScriptSession', () => {
  it('holds one lease, and its end runs DISCARD ALL once and gives the client back', async () => {
    const fake = fakeLease('ok');
    const asked: string[] = [];
    const open = postgresqlScriptSession({
      acquire: async (_target, database) => {
        asked.push(database);
        return fake.lease;
      }
    });
    const session = await open(input, new AbortController().signal);
    const held = (session.policy as { held: HeldLease }).held;
    // A statement's run hands the lease back clean; the session stays usable.
    heldLease(held).release(true);
    expect(session.usable()).toBe(true);
    await session.end();
    await session.end();
    expect(asked).toEqual(['shop']);
    expect(fake.sent).toEqual(['DISCARD ALL']);
    expect(fake.released).toEqual([true]);
  });

  it('a statement that leaves the client unknown makes it unusable, and its end ends the client', async () => {
    const fake = fakeLease('ok');
    const session = await postgresqlScriptSession({ acquire: async () => fake.lease })(
      input,
      new AbortController().signal
    );
    heldLease((session.policy as { held: HeldLease }).held).release(false);
    expect(session.usable()).toBe(false);
    await session.end();
    expect(fake.sent).toEqual([]);
    expect(fake.released).toEqual([false]);
  });

  it('a DISCARD ALL that fails ends the client', async () => {
    const fake = fakeLease('fails');
    const session = await postgresqlScriptSession({ acquire: async () => fake.lease })(
      input,
      new AbortController().signal
    );
    await session.end();
    expect(fake.released).toEqual([false]);
  });

  it('RESET ALL after each statement keeps a setting from the next one; a failed reset ends it', async () => {
    const fake = fakeLease('ok');
    const session = await postgresqlScriptSession({ acquire: async () => fake.lease })(
      input,
      new AbortController().signal
    );
    await session.reset?.();
    expect(fake.sent).toEqual(['RESET ALL']);
    expect(session.usable()).toBe(true);
    const failing = fakeLease('fails');
    const broken = await postgresqlScriptSession({ acquire: async () => failing.lease })(
      input,
      new AbortController().signal
    );
    await broken.reset?.();
    expect(broken.usable()).toBe(false);
    await broken.end();
    expect(failing.sent).toEqual(['RESET ALL']);
    expect(failing.released).toEqual([false]);
  });

  it("replays the script's SET statements after each RESET ALL, in order", async () => {
    const fake = fakeLease('ok');
    const session = await postgresqlScriptSession({ acquire: async () => fake.lease })(
      input,
      new AbortController().signal
    );
    const held = (session.policy as { held: HeldLease }).held;
    held.keep?.({ text: 'SET work_mem = 1024' });
    held.keep?.({ text: 'RESET work_mem' });
    held.keep?.({ text: 'SET search_path = a' });
    await session.reset?.();
    expect(fake.sent).toEqual([
      'RESET ALL',
      'SET work_mem = 1024',
      'RESET work_mem',
      'SET search_path = a'
    ]);
    expect(session.usable()).toBe(true);
  });

  it('a replay that fails makes the session unusable and replays no more', async () => {
    const sent: string[] = [];
    const lease = {
      client: {
        query: async (text: string) => {
          sent.push(text);
          if (text.startsWith('SET work_mem')) throw new Error('invalid value');
          return { rows: [] };
        }
      },
      connectionId: 'p',
      database: 'shop',
      control: async () => undefined,
      release: () => {}
    } as unknown as PostgresqlLease;
    const session = await postgresqlScriptSession({ acquire: async () => lease })(
      input,
      new AbortController().signal
    );
    const held = (session.policy as { held: HeldLease }).held;
    held.keep?.({ text: 'SET work_mem = 1024' });
    held.keep?.({ text: 'SET search_path = a' });
    await session.reset?.();
    expect(sent).toEqual(['RESET ALL', 'SET work_mem = 1024']);
    expect(session.usable()).toBe(false);
  });
});
