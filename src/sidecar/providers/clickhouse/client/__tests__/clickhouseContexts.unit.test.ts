import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import {
  CLICKHOUSE_REQUESTS_PER_PROFILE,
  ClickhouseContexts,
  type ClickhouseTarget,
  clickhouseEndpointOf,
  clickhouseHostOf,
  profileSettings
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { watchAdmission } from '@sidecar/providers/run/admissionWait';
import { rejection } from '@tests/helpers/rejection';

/**
 * The ClickHouse contexts on a fake server: the four permits and their queue, the probe of the
 * user's `readonly`, the floor, the idle end and the close rules. The live suite
 * (`tests/integration/providers/clickhouse/client/clickhouseConnection.integration.test.ts`) checks the real server.
 */

let readonlyLevel = '0';
let probes = 0;
let failProbe = false;
/** A probe waits for this while it is set. */
let probeHold: Promise<void> | null = null;
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const query = await request.text();
      if (query.includes("getSetting('readonly')")) {
        probes++;
        if (probeHold) await probeHold;
        if (failProbe) {
          return new Response(
            'Code: 516. DB::Exception: monghoul: Authentication failed. (AUTHENTICATION_FAILED)',
            {
              status: 403,
              headers: { 'X-ClickHouse-Exception-Code': '516' }
            }
          );
        }
        return new Response(`${readonlyLevel}\n`);
      }
      return new Response('1\n');
    }
  });
});
afterAll(() => server.stop(true));

beforeEach(() => {
  readonlyLevel = '0';
  probes = 0;
  failProbe = false;
});

const noTunnels = {} as SSHTunnel;

function target(over: Partial<ClickhouseConfig> = {}, revision = 1): ClickhouseTarget {
  return {
    connectionId: 'ch-1',
    revision,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: server.port as number,
      database: 'default',
      username: 'monghoul',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only',
      ...over
    },
    password: 'secret',
    sshPassword: undefined
  };
}

describe('the ClickHouse endpoint and settings', () => {
  it('dials the saved host, or 127.0.0.1 through a tunnel, and keeps the saved host as the identity', () => {
    const direct = clickhouseEndpointOf(
      target({ host: '[::1]', tls: { mode: 'verify-system' } }),
      null,
      null
    );
    expect(direct).toMatchObject({ protocol: 'https', dialHost: '::1', identityHost: '::1' });
    const tunnelled = clickhouseEndpointOf(
      target({ host: 'ch.internal', port: 8443, tls: { mode: 'verify-ca', caPath: 'ca.crt' } }),
      { localPort: 41000 } as never,
      'PEM'
    );
    expect(tunnelled).toMatchObject({
      dialHost: '127.0.0.1',
      port: 41000,
      identityHost: 'ch.internal',
      caPem: 'PEM',
      password: 'secret'
    });
    expect(clickhouseEndpointOf({ ...target(), password: undefined }, null, null).password).toBe(
      ''
    );
    expect(() => clickhouseHostOf(' ch')).toThrow('outer whitespace');
    expect(() => clickhouseHostOf('')).toThrow('must not be empty');
  });

  it('a read-only profile sends readonly = 2 unless the user has readonly = 1', () => {
    const ro = target().config;
    const rw = target({ accessMode: 'read-write' }).config;
    expect(profileSettings(ro, 0)).toEqual({ readonly: 2 });
    expect(profileSettings(ro, 2)).toEqual({ readonly: 2 });
    expect(profileSettings(ro, 1)).toEqual({});
    expect(profileSettings(rw, 0)).toEqual({});
    expect(profileSettings(rw, 1)).toEqual({});
  });
});

describe('ClickhouseContexts', () => {
  it('probes the user once a generation, and a failed probe is asked again', async () => {
    const statuses: boolean[] = [];
    const contexts = new ClickhouseContexts(noTunnels, (_id, open) => statuses.push(open));
    readonlyLevel = '1';
    const first = await contexts.lease(target());
    expect(first.userReadonly).toBe(1);
    expect(first.settings).toEqual({});
    first.release();
    first.release();
    const second = await contexts.lease(target());
    second.release();
    expect(probes).toBe(1);
    expect(statuses).toEqual([true]);
    expect(contexts.isOpen('ch-1')).toBe(true);
    await contexts.close('ch-1');
    expect(statuses).toEqual([true, false]);

    failProbe = true;
    expect((await rejection<Error>(contexts.lease(target()))).message).toContain(
      'Authentication failed'
    );
    expect(contexts.inFlight('ch-1')).toBe(0);
    failProbe = false;
    readonlyLevel = '2';
    const third = await contexts.lease(target());
    expect(third.userReadonly).toBe(2);
    expect(third.settings).toEqual({ readonly: 2 });
    third.release();
    await contexts.closeAll();
  });

  it('refuses a request after the shutdown, and opens no generation for it', async () => {
    const statuses: boolean[] = [];
    const contexts = new ClickhouseContexts(noTunnels, (_id, open) => statuses.push(open));
    const lease = await contexts.lease(target());
    lease.release();
    await contexts.closeAll();
    expect(statuses).toEqual([true, false]);
    const before = probes;
    expect((await rejection<Error>(contexts.lease(target()))).message).toBe(CONNECTION_CANCELLED);
    expect(probes).toBe(before);
    expect(contexts.isOpen('ch-1')).toBe(false);
    expect(contexts.openIds()).toEqual([]);
    expect(statuses).toEqual([true, false]);
  });

  it('holds four requests in flight; the fifth waits, first in first out, and an abort leaves the queue', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++)
      held.push(await contexts.lease(target()));
    expect(contexts.inFlight('ch-1')).toBe(4);
    const order: string[] = [];
    const stop = new AbortController();
    const aborted = contexts.lease(target(), stop.signal);
    const fifth = contexts.lease(target()).then((lease) => {
      order.push('fifth');
      return lease;
    });
    const sixth = contexts.lease(target()).then((lease) => {
      order.push('sixth');
      return lease;
    });
    stop.abort(new Error('stopped'));
    expect((await rejection<Error>(aborted)).message).toBe('stopped');
    held[0]?.release();
    const five = await fifth;
    expect(order).toEqual(['fifth']);
    held[1]?.release();
    const six = await sixth;
    expect(order).toEqual(['fifth', 'sixth']);
    expect(contexts.inFlight('ch-1')).toBe(4);
    for (const lease of [held[2], held[3], five, six]) lease?.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('a lease that queues reports its wait to its signal, and the wait ends when it leaves', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const events: string[] = [];
    const watched = (name: string) => {
      const stop = new AbortController();
      watchAdmission(stop.signal, {
        start: () => events.push(`${name} start`),
        end: () => events.push(`${name} end`)
      });
      return stop;
    };
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++) {
      held.push(await contexts.lease(target(), watched(`held ${i}`).signal));
    }
    // A lease with a free permit never waits.
    expect(events).toEqual([]);
    const waiter = contexts.lease(target(), watched('fifth').signal);
    const stopped = watched('sixth');
    const aborted = contexts.lease(target(), stopped.signal);
    expect(events).toEqual(['fifth start', 'sixth start']);
    stopped.abort(new Error('stopped'));
    await rejection(aborted);
    expect(events).toEqual(['fifth start', 'sixth start', 'sixth end']);
    held[0]?.release();
    const fifth = await waiter;
    expect(events.at(-1)).toBe('fifth end');
    for (const lease of [held[1], held[2], held[3], fifth]) lease?.release();
    await contexts.closeAll();
  });

  it("the monitor's lease is outside the queue: it never waits, and its release wakes no one", async () => {
    const contexts = new ClickhouseContexts(noTunnels, undefined, 30);
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++)
      held.push(await contexts.lease(target()));
    let fifth = false;
    const waiting = contexts.lease(target()).then((lease) => {
      fifth = true;
      return lease;
    });
    // Four are out and one waits: the monitor's request still goes at once, and takes no permit.
    const monitor = await contexts.lease(target(), undefined, { outsideQueue: true });
    expect(contexts.inFlight('ch-1')).toBe(4);
    monitor.release();
    await Bun.sleep(0);
    expect([fifth, contexts.inFlight('ch-1')]).toEqual([false, 4]);
    held[0]?.release();
    const five = await waiting;
    expect(contexts.inFlight('ch-1')).toBe(4);
    for (const lease of [held[1], held[2], held[3], five]) lease?.release();
    // It keeps the generation from its idle end while it is out.
    const watching = await contexts.lease(target(), undefined, { outsideQueue: true });
    await Bun.sleep(80);
    expect(contexts.isOpen('ch-1')).toBe(true);
    watching.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it("three user leases and the monitor's: a fourth user lease goes at once", async () => {
    const contexts = new ClickhouseContexts(noTunnels, undefined, 30);
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE - 1; i++)
      held.push(await contexts.lease(target()));
    const monitor = await contexts.lease(target(), undefined, { outsideQueue: true });
    let fourth = false;
    const lease = contexts.lease(target()).then((l) => {
      fourth = true;
      return l;
    });
    await Bun.sleep(10);
    // The monitor's request takes no permit: the fourth user request does not wait for it.
    expect([fourth, contexts.inFlight('ch-1')]).toEqual([true, 4]);
    monitor.release();
    for (const l of [...held, await lease]) l?.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('refuses a revision below the floor and a refused profile', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    contexts.raiseFloor('ch-1', 3);
    expect(await rejection(contexts.lease(target({}, 2)))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    (await contexts.lease(target({}, 3))).release();
    contexts.refuse('ch-1');
    expect(await rejection(contexts.lease(target({}, 3)))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    contexts.allow('ch-1');
    (await contexts.lease(target({}, 3))).release();
    await contexts.closeAll();
  });

  it('an edit lets the old requests finish; a disconnect aborts them and rejects the waiters', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const old = await contexts.lease(target({}, 1));
    contexts.raiseFloor('ch-1', 2);
    const fresh = await contexts.lease(target({}, 2));
    expect(old.generation).not.toBe(fresh.generation);
    expect(old.signal.aborted).toBe(false);
    old.release();
    fresh.release();

    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++)
      held.push(await contexts.lease(target({}, 2)));
    const waiting = contexts.lease(target({}, 2));
    await contexts.close('ch-1');
    expect((await rejection<Error>(waiting)).message).toBe(CONNECTION_CANCELLED);
    for (const lease of held) expect(lease.signal.aborted).toBe(true);
    for (const lease of held) lease.release();
    expect(contexts.isOpen('ch-1')).toBe(false);
  });

  it('an edit close below its revision keeps a generation of that revision', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const lease = await contexts.lease(target({}, 5));
    lease.release();
    await contexts.close('ch-1', 5);
    expect(contexts.isOpen('ch-1')).toBe(true);
    await contexts.close('ch-1', 6);
    expect(contexts.isOpen('ch-1')).toBe(false);
  });

  it('a generation with no request in flight ends after the idle time', async () => {
    const statuses: boolean[] = [];
    const contexts = new ClickhouseContexts(noTunnels, (_id, open) => statuses.push(open), 30);
    (await contexts.lease(target())).release();
    expect(contexts.isOpen('ch-1')).toBe(true);
    await Bun.sleep(80);
    expect(contexts.isOpen('ch-1')).toBe(false);
    expect(statuses).toEqual([true, false]);
    // A request in flight keeps it.
    const lease = await contexts.lease(target());
    await Bun.sleep(80);
    expect(contexts.isOpen('ch-1')).toBe(true);
    lease.release();
    expect(probes).toBe(2);
    await contexts.closeAll();
  });

  it('a caller abort before the permit throws its reason', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const stop = new AbortController();
    stop.abort(new Error('early'));
    expect((await rejection<Error>(contexts.lease(target(), stop.signal))).message).toBe('early');
  });

  it('a probe that fails after its caller stopped does not fail the next caller', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    let release: () => void = () => {};
    probeHold = new Promise((resolve) => {
      release = resolve;
    });
    failProbe = true;
    const stop = new AbortController();
    const first = contexts.lease(target(), stop.signal);
    await Bun.sleep(20);
    stop.abort(new Error('stopped'));
    expect((await rejection<Error>(first)).message).toBe('stopped');
    probeHold = null;
    release();
    // The probe failed after its caller left; the next request asks again and gets its answer.
    await Bun.sleep(20);
    failProbe = false;
    const next = await contexts.lease(target());
    expect(next.userReadonly).toBe(0);
    next.release();
    await contexts.closeAll();
  });

  it('a target of another client key opens a new generation; an older one is stale', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const old = await contexts.lease(target({}, 1));
    // The edit committed a new password at revision 2 before the floor rose.
    const fresh = await contexts.lease({ ...target({}, 2), password: 'new-secret' });
    expect(fresh.generation).not.toBe(old.generation);
    expect(fresh.endpoint.password).toBe('new-secret');
    old.release();
    // A request that read revision 1 does not replace the newer generation.
    expect(await rejection(contexts.lease(target({}, 1)))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    // A policy edit (same client key, a later revision) keeps the generation.
    const policy = await contexts.lease({
      ...target({ accessMode: 'read-write' }, 3),
      password: 'new-secret'
    });
    expect(policy.generation).toBe(fresh.generation);
    fresh.release();
    policy.release();
    await contexts.closeAll();
  });
});
