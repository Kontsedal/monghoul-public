import { describe, expect, it } from 'bun:test';
import type {
  HeldLease,
  PostgresqlLease
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { PostgresqlReads } from '@sidecar/providers/postgresql/run/postgresqlReads';

/**
 * A script's SET on its held lease: the command sent is `set_config` with bound values, never the
 * statement's text; the session keeps it; and a Stop ends a SET with no answer at once and ends the
 * client.
 */

function heldOf(answer: 'ok' | 'never') {
  const sent: { text: string; values?: unknown[] }[] = [];
  const done: boolean[] = [];
  const kept: unknown[] = [];
  const lease = {
    client: {
      query: (text: string, values?: unknown[]) => {
        sent.push(values ? { text, values } : { text });
        return answer === 'ok' ? Promise.resolve({ rows: [] }) : new Promise(() => {});
      }
    },
    connectionId: 'p',
    database: 'shop',
    control: async () => undefined,
    release: () => {}
  } as unknown as PostgresqlLease;
  const held: HeldLease = {
    lease,
    done: (clean) => done.push(clean),
    keep: (command) => kept.push(command)
  };
  return { held, sent, done, kept };
}

const runOf = (signal: AbortSignal) => ({
  operationId: 'op-set',
  requestDigest: 'd',
  target: { connectionId: 'p', revision: 1, config: { queryTimeoutMs: 30_000 } } as never,
  database: 'shop',
  schema: null,
  text: "SET search_path = 'public\\''; DELETE FROM items; --'",
  mode: 'session' as const,
  command: 'SET',
  resultLimit: 1000,
  deadlineAt: Date.now() + 60_000,
  signal
});

const reads = new PostgresqlReads({} as never);
const SETTING = { name: 'search_path', local: false, reset: false, value: '"public\'"' };

describe('PostgresqlReads.session', () => {
  it('sends set_config with the value bound, never the text, and the session keeps it', async () => {
    const { held, sent, done, kept } = heldOf('ok');
    const result = await reads.session(runOf(new AbortController().signal), held, SETTING);
    expect(result.status).toBe('success');
    expect(sent).toEqual([
      {
        text: 'SELECT pg_catalog.set_config($1, $2, false)',
        values: ['search_path', '"public\'"']
      }
    ]);
    expect(kept).toEqual(sent);
    expect(done).toEqual([true]);
  });

  it('a Stop ends a SET with no answer at once and ends the client', async () => {
    const { held, done, kept } = heldOf('never');
    const controller = new AbortController();
    const pending = reads.session(runOf(controller.signal), held, SETTING);
    controller.abort();
    const result = await pending;
    expect(result.status).toBe('cancelled');
    expect(done).toEqual([false]);
    expect(kept).toEqual([]);
  });
});
