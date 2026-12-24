import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import {
  CLICKHOUSE_CLOSE_WAIT_MS,
  CLICKHOUSE_IDLE_MS,
  CLICKHOUSE_REQUESTS_PER_PROFILE,
  ClickhouseContexts,
  type ClickhouseTarget,
  clickhouseCaPemOf,
  clickhouseSshConfigOf
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The generation rules of the ClickHouse contexts that the first suite does not pin: the client
 * key, the floor while a request opens, the tunnel life and the permits. A fake HTTP server answers
 * the probe and a fake tunnel counts its opens and closes.
 */

let probes = 0;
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
        return new Response('0\n');
      }
      return new Response('1\n');
    }
  });
});
afterAll(() => server.stop(true));

beforeEach(() => {
  probes = 0;
  probeHold = null;
  fakeTunnel.reset();
});

/** A tunnel service that dials the fake server and counts what happens to it. */
const fakeTunnel = {
  opens: 0,
  closes: 0,
  failNext: false,
  hosts: [] as string[],
  reset() {
    this.opens = 0;
    this.closes = 0;
    this.failNext = false;
    this.hosts = [];
  },
  service: {
    async createTunnel(_config: unknown, remoteHost: string): Promise<TunnelInfo> {
      fakeTunnel.opens++;
      fakeTunnel.hosts.push(remoteHost);
      if (fakeTunnel.failNext) {
        fakeTunnel.failNext = false;
        throw new Error('ssh refused');
      }
      return {
        id: `t${fakeTunnel.opens}`,
        localPort: server.port as number,
        close: async () => {
          fakeTunnel.closes++;
        }
      };
    }
  } as unknown as SSHTunnel
};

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

/** A target that goes through the fake tunnel. */
function sshTarget(
  over: Partial<ClickhouseConfig> = {},
  ssh: Partial<NonNullable<ClickhouseConfig['ssh']>> = {},
  revision = 1,
  sshPassword: string | undefined = 'ssh-secret'
): ClickhouseTarget {
  return {
    ...target(
      {
        host: 'ch.internal',
        ssh: { host: 'jump', port: 22, username: 'jumper', authMethod: 'password', ...ssh },
        ...over
      },
      revision
    ),
    sshPassword
  };
}

describe('the SSH settings and the CA text of a target', () => {
  it('copies the SSH password into the tunnel settings, and none without SSH', () => {
    expect(clickhouseSshConfigOf(target())).toBeNull();
    const config = clickhouseSshConfigOf(sshTarget({}, {}, 1, 'pw-1'));
    expect(config).toMatchObject({
      enabled: true,
      host: 'jump',
      port: 22,
      username: 'jumper',
      authMethod: 'password',
      password: 'pw-1'
    });
  });

  it('reads the CA file only for verify-ca with a path', async () => {
    const text = await Bun.file(import.meta.path).text();
    const read = await clickhouseCaPemOf(
      target({ tls: { mode: 'verify-ca', caPath: import.meta.path } }).config
    );
    expect(read).toBe(text);
    expect(await clickhouseCaPemOf(target({ tls: { mode: 'verify-ca' } }).config)).toBeNull();
    expect(
      await clickhouseCaPemOf(
        target({ tls: { mode: 'verify-system', caPath: import.meta.path } }).config
      )
    ).toBeNull();
    expect(await clickhouseCaPemOf(target().config)).toBeNull();
  });
});

describe('the default idle time', () => {
  it('is 60 seconds', () => {
    expect(CLICKHOUSE_IDLE_MS).toBe(60_000);
  });
});

describe('the client key', () => {
  async function opensNewGeneration(first: ClickhouseTarget, second: ClickhouseTarget) {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    const one = await contexts.lease(first);
    const two = await contexts.lease(second);
    const different = one.generation !== two.generation;
    one.release();
    two.release();
    await contexts.closeAll();
    return different;
  }

  it('a target with the same key joins the generation', async () => {
    expect(await opensNewGeneration(sshTarget(), sshTarget())).toBe(false);
  });

  it('a target that differs only by host opens a new generation', async () => {
    expect(await opensNewGeneration(sshTarget(), sshTarget({ host: 'other.internal' }))).toBe(true);
  });

  it('a target that differs only by SSH settings opens a new generation', async () => {
    expect(await opensNewGeneration(sshTarget(), sshTarget({}, { username: 'other' }))).toBe(true);
    expect(await opensNewGeneration(sshTarget(), sshTarget({}, { host: 'jump2' }))).toBe(true);
  });

  it('a target that differs only by SSH password opens a new generation', async () => {
    expect(await opensNewGeneration(sshTarget(), sshTarget({}, {}, 1, 'other-secret'))).toBe(true);
    expect(await opensNewGeneration(sshTarget(), sshTarget({}, {}, 1, ''))).toBe(true);
  });
});

describe('the floor and stale callers', () => {
  it('a caller below the floor is refused at once: no tunnel and no probe', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    contexts.raiseFloor('ch-1', 3);
    expect(await rejection(contexts.lease(sshTarget({}, {}, 2)))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    expect(probes).toBe(0);
    expect(fakeTunnel.opens).toBe(0);
    await contexts.closeAll();
  });

  it('a floor that rises while the probe runs refuses the caller', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    let go: () => void = () => {};
    probeHold = new Promise((resolve) => {
      go = resolve;
    });
    const pending = contexts.lease(target({}, 1));
    await Bun.sleep(30);
    expect(probes).toBe(1);
    contexts.raiseFloor('ch-1', 2);
    go();
    expect(await rejection(pending)).toBeInstanceOf(StaleProfileRevisionError);
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('a profile refused while the probe runs refuses the caller', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    let go: () => void = () => {};
    probeHold = new Promise((resolve) => {
      go = resolve;
    });
    const pending = contexts.lease(target({}, 1));
    await Bun.sleep(30);
    contexts.refuse('ch-1');
    go();
    expect(await rejection(pending)).toBeInstanceOf(StaleProfileRevisionError);
    await contexts.closeAll();
  });

  it('an older target of the same key starts a new generation when the floor moved', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const newer = await contexts.lease(target({}, 5));
    contexts.raiseFloor('ch-1', 3);
    const older = await contexts.lease(target({}, 4));
    expect(older.generation).not.toBe(newer.generation);
    newer.release();
    older.release();
    await contexts.closeAll();
  });
});

describe('closing generations', () => {
  it('a disconnect right after a lease starts rejects it with the cancel error', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const pending = contexts.lease(target());
    const closing = contexts.close('ch-1');
    expect((await rejection<Error>(pending)).message).toBe(CONNECTION_CANCELLED);
    await closing;
    expect(contexts.inFlight('ch-1')).toBe(0);
    expect(contexts.isOpen('ch-1')).toBe(false);
    await contexts.closeAll();
  });

  it('an edit right after a lease starts makes it start again on a new generation', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const pending = contexts.lease(target({}, 1));
    await contexts.close('ch-1', 2);
    const lease = await pending;
    expect(contexts.inFlight('ch-1')).toBe(1);
    lease.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('a close with no request in flight ends the tunnel', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    (await contexts.lease(sshTarget())).release();
    expect(fakeTunnel.opens).toBe(1);
    expect(fakeTunnel.closes).toBe(0);
    await contexts.close('ch-1');
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(1);
  });

  it('the idle end closes the tunnel once', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service, () => {}, 20);
    (await contexts.lease(sshTarget())).release();
    await Bun.sleep(80);
    expect(contexts.isOpen('ch-1')).toBe(false);
    expect(fakeTunnel.closes).toBe(1);
    await contexts.closeAll();
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(1);
  });

  it('an edit keeps the old tunnel until its last request returns, then closes it once', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    const one = await contexts.lease(sshTarget());
    const two = await contexts.lease(sshTarget());
    await contexts.close('ch-1', 2);
    one.release();
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(0);
    two.release();
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(1);
    // The next generation opens its own tunnel.
    const next = await contexts.lease(sshTarget({}, {}, 2));
    expect(fakeTunnel.opens).toBe(2);
    next.release();
    await contexts.closeAll();
  });

  it('the shutdown waits for the requests in flight, so a KILL keeps its tunnel', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    const write = await contexts.lease(sshTarget());
    let ended = false;
    const closing = contexts.closeAll().then(() => {
      ended = true;
    });
    // The write's lifecycle aborts: it sends its KILL now, and holds its permit until the KILL ends.
    expect(write.lifecycle.aborted).toBe(true);
    await Bun.sleep(30);
    expect(ended).toBe(false);
    expect(fakeTunnel.closes).toBe(0);
    write.release();
    await closing;
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(1);
  });

  it('the shutdown waits no longer than its limit for a request that never returns', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    await contexts.lease(sshTarget());
    const started = performance.now();
    await contexts.closeAll(60);
    expect(performance.now() - started).toBeGreaterThanOrEqual(50);
    expect(CLICKHOUSE_CLOSE_WAIT_MS).toBeLessThan(5_000);
  });
});

describe('the permits', () => {
  it('the fifth caller waits while four requests are in flight', async () => {
    const contexts = new ClickhouseContexts(noTunnels);
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++)
      held.push(await contexts.lease(target()));
    let done = false;
    const fifth = contexts.lease(target()).then((lease) => {
      done = true;
      return lease;
    });
    await Bun.sleep(40);
    expect(done).toBe(false);
    expect(contexts.inFlight('ch-1')).toBe(CLICKHOUSE_REQUESTS_PER_PROFILE);
    held[0]?.release();
    const five = await fifth;
    expect(contexts.inFlight('ch-1')).toBe(CLICKHOUSE_REQUESTS_PER_PROFILE);
    for (const lease of [...held.slice(1), five]) lease.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('an edit hands the permit of a waiter to a new generation and counts it', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    const held = [];
    for (let i = 0; i < CLICKHOUSE_REQUESTS_PER_PROFILE; i++)
      held.push(await contexts.lease(sshTarget()));
    const waiter = contexts.lease(sshTarget());
    await Bun.sleep(20);
    await contexts.close('ch-1', 2);
    const moved = await waiter;
    expect(moved.generation).not.toBe(held[0]?.generation);
    expect(contexts.inFlight('ch-1')).toBe(1);
    // The old tunnel stays open until the last of the four old requests returns.
    for (const lease of held.slice(0, 3)) lease.release();
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(0);
    held[3]?.release();
    await Bun.sleep(10);
    expect(fakeTunnel.closes).toBe(1);
    moved.release();
    expect(contexts.inFlight('ch-1')).toBe(0);
    await contexts.closeAll();
  });

  it('the idle time does not run while a request is in flight', async () => {
    const contexts = new ClickhouseContexts(noTunnels, () => {}, 30);
    const one = await contexts.lease(target());
    const two = await contexts.lease(target());
    one.release();
    await Bun.sleep(90);
    expect(contexts.isOpen('ch-1')).toBe(true);
    expect(contexts.inFlight('ch-1')).toBe(1);
    two.release();
    await Bun.sleep(90);
    expect(contexts.isOpen('ch-1')).toBe(false);
    await contexts.closeAll();
  });
});

describe('the tunnel of a generation', () => {
  it('two requests share one tunnel', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    const one = await contexts.lease(sshTarget());
    const two = await contexts.lease(sshTarget());
    expect(fakeTunnel.opens).toBe(1);
    expect(fakeTunnel.hosts).toEqual(['ch.internal']);
    one.release();
    two.release();
    await contexts.closeAll();
  });

  it('a tunnel that fails is opened again by the next request', async () => {
    const contexts = new ClickhouseContexts(fakeTunnel.service);
    fakeTunnel.failNext = true;
    expect((await rejection<Error>(contexts.lease(sshTarget()))).message).toBe('ssh refused');
    await Bun.sleep(10);
    const next = await contexts.lease(sshTarget());
    expect(fakeTunnel.opens).toBe(2);
    next.release();
    await contexts.closeAll();
  });
});
