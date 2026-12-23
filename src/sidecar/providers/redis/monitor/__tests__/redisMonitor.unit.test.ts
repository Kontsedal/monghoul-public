/**
 * The Redis Cluster Monitor on scripted replies: what each command's refusal becomes, the CONFIG
 * fallback, the Live list's own clients, and every Kill outcome.
 */
import { describe, expect, it } from 'bun:test';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { RedisMonitor } from '@sidecar/providers/redis/monitor/redisMonitor';
import {
  OWN_CLIENT_TEXT,
  READ_ONLY_KILL_TEXT,
  redisMonitoringFeature
} from '@sidecar/providers/redis/monitor/redisMonitoring';
import { rejection } from '@tests/helpers/rejection';
import { TRPCError } from '@trpc/server';

const bulk = (text: string): RedisReply => ({
  kind: 'bulk',
  bytes: new TextEncoder().encode(text)
});
const err = (text: string): RedisReply => ({
  kind: 'error',
  bytes: new TextEncoder().encode(text)
});
const int = (n: number): RedisReply => ({ kind: 'integer', text: String(n) });

const target = (revision = 1, accessMode: 'read-only' | 'read-write' = 'read-write') =>
  ({
    connectionId: 'r1',
    revision,
    name: 'Cache',
    config: { host: 'cache.local', port: 6379, database: 0, accessMode, queryTimeoutMs: 5000 }
  }) as unknown as RedisTarget;

/** A fake `read` that answers each command by its first words, and records what was sent. */
function scripted(answer: (words: string) => RedisReply) {
  const sent: string[] = [];
  const read = async (
    _target: RedisTarget,
    request: {
      commands: readonly (readonly (string | Uint8Array)[])[];
      on?: 'monitor';
      database?: number | null;
    }
  ) => {
    expect(request.on).toBe('monitor');
    // INFO, CLIENT and SLOWLOG are the server's: no SELECT (review rm B6).
    expect(request.database).toBeNull();
    return request.commands.map((command) => {
      const words = command.map(String).join(' ');
      sent.push(words);
      return answer(words);
    });
  };
  return { sent, connections: { read } as never };
}

const client = (id: string, over = '') =>
  `id=${id} addr=10.0.0.9:4000 name= age=5 idle=1 flags=N db=2 tot-mem=1 cmd=get user=app ${over}`;

describe('RedisMonitor.snapshot', () => {
  it('makes a refused INFO a section that is not available, not an error', async () => {
    const { connections } = scripted(() =>
      err('NOPERM User reader has no permissions to run the info command')
    );
    const sample = await new RedisMonitor({ connections }).snapshot(
      target(),
      new AbortController().signal
    );
    expect(sample.server).toBeNull();
    expect(sample.unavailable).toEqual([
      { section: 'info', reason: 'privilege', hint: expect.stringContaining('+info') }
    ]);
  });

  it('reads maxclients from CONFIG once per revision when INFO has none (Redis 6.2)', async () => {
    const { sent, connections } = scripted((words) =>
      words === 'INFO'
        ? bulk('# Server\r\nredis_version:6.2.14\r\nrole:master\r\nuptime_in_seconds:9\r\n')
        : { kind: 'array', items: [bulk('maxclients'), bulk('4064')] }
    );
    const monitor = new RedisMonitor({ connections });
    const signal = new AbortController().signal;
    expect((await monitor.snapshot(target(1), signal)).maxClients).toBe(4064);
    expect((await monitor.snapshot(target(1), signal)).maxClients).toBe(4064);
    expect(sent.filter((w) => w.startsWith('CONFIG'))).toHaveLength(1);
    await monitor.snapshot(target(2), signal);
    expect(sent.filter((w) => w.startsWith('CONFIG'))).toHaveLength(2);
  });

  it('leaves the Clients ratio out when CONFIG is refused, and keeps the sample', async () => {
    const { connections } = scripted((words) =>
      words === 'INFO' ? bulk('redis_version:6.2.14\nrole:master\n') : err('NOPERM no config')
    );
    const sample = await new RedisMonitor({ connections }).snapshot(
      target(),
      new AbortController().signal
    );
    expect(sample.maxClients).toBeNull();
    expect(sample.server?.endpoint).toBe('cache.local:6379');
  });
});

describe('RedisMonitor.operations and slowLog', () => {
  it('leaves out the monitor`s own client by its id', async () => {
    const { connections } = scripted((words) =>
      words === 'CLIENT ID' ? int(42) : bulk([client('42'), client('7')].join('\n'))
    );
    const list = await new RedisMonitor({ connections }).operations(
      target(),
      0,
      new AbortController().signal
    );
    expect(list.clients.map((c) => c.id)).toEqual(['7']);
    expect(list.unavailable).toBeNull();
  });

  it('keeps the clients blocked at least the filter`s seconds', async () => {
    const { connections } = scripted((words) =>
      words === 'CLIENT ID'
        ? int(1)
        : bulk([client('5', 'flags=b idle=30'), client('6', 'idle=90')].join('\n'))
    );
    const list = await new RedisMonitor({ connections }).operations(
      target(),
      10,
      new AbortController().signal
    );
    expect(list.clients.map((c) => c.id)).toEqual(['5']);
  });

  it('says which grant a refused CLIENT LIST and SLOWLOG need', async () => {
    const { connections } = scripted((words) =>
      words === 'CLIENT ID' ? int(1) : err('NOPERM no')
    );
    const monitor = new RedisMonitor({ connections });
    const signal = new AbortController().signal;
    expect((await monitor.operations(target(), 0, signal)).unavailable?.hint).toContain(
      '+client|list'
    );
    expect((await monitor.slowLog(target(), signal)).unavailable?.hint).toContain('+slowlog');
  });
});

describe('RedisMonitor.kill', () => {
  const run = (answer: (words: string) => RedisReply, writeProtection = false, bypass = false) => {
    const { sent, connections } = scripted(answer);
    const outcome = new RedisMonitor({ connections }).kill(
      target(),
      { clientId: '7', addr: '10.0.0.9:4000' },
      writeProtection,
      bypass,
      new AbortController().signal
    );
    return { sent, outcome };
  };
  const list = (words: string, row: string, killed: RedisReply = int(1)) =>
    words === 'CLIENT ID' ? int(42) : words.startsWith('CLIENT LIST') ? bulk(row) : killed;

  it('kills a client named by its id and its address', async () => {
    const { sent, outcome } = run((w) => list(w, client('7')));
    expect(await outcome).toEqual({ kind: 'requested' });
    expect(sent).toContain('CLIENT KILL ID 7 ADDR 10.0.0.9:4000');
  });

  it('calls a reused id with another address ended, and kills nothing', async () => {
    const { sent, outcome } = run((w) =>
      list(w, client('7').replace('10.0.0.9:4000', '10.0.0.8:5555'))
    );
    expect(await outcome).toEqual({ kind: 'ended' });
    expect(sent.some((w) => w.startsWith('CLIENT KILL'))).toBe(false);
  });

  it('calls a client that is gone ended', async () => {
    expect(await run((w) => list(w, '')).outcome).toEqual({ kind: 'ended' });
  });

  it('refuses Monghoul`s own clients', async () => {
    expect(await run((w) => list(w, client('7', 'name=monghoul-browse'))).outcome).toEqual({
      kind: 'own'
    });
  });

  it('asks for the confirm on a write-protected profile, then kills', async () => {
    expect(await run((w) => list(w, client('7')), true).outcome).toEqual({
      kind: 'protected',
      database: 2
    });
    expect(await run((w) => list(w, client('7')), true, true).outcome).toEqual({
      kind: 'requested'
    });
  });

  it('an ERR at the list or the kill is a failure, not ended', async () => {
    const atList = await run((w) => (w === 'CLIENT ID' ? int(42) : err('ERR proxy refuses LIST')))
      .outcome;
    expect(atList).toEqual({ kind: 'failed', message: expect.stringContaining('proxy refuses') });
    const atKill = await run((w) => list(w, client('7'), err('ERR proxy refuses KILL'))).outcome;
    expect(atKill).toMatchObject({ kind: 'failed' });
  });

  it('turns a refused CLIENT KILL into denied', async () => {
    expect(await run((w) => list(w, client('7'), err('NOPERM no kill'))).outcome).toEqual({
      kind: 'denied'
    });
  });
});

describe('redisMonitoringFeature.cancelOperation', () => {
  it('refuses a read-only profile before any command', async () => {
    const { sent, connections } = scripted(() => int(1));
    const feature = redisMonitoringFeature({
      connections,
      targetOf: async () => target(),
      runProfileOf: async () => ({
        name: 'Cache',
        target: target(1, 'read-only'),
        writeProtection: false
      })
    });
    const call = feature.cancelOperation(
      'r1',
      { clientId: '7', addr: '10.0.0.9:4000', action: 'kill' },
      new AbortController().signal
    );
    expect((await rejection(call)).message).toBe(READ_ONLY_KILL_TEXT);
    expect(sent).toEqual([]);
  });

  it('answers the monitor`s own client with plain words', async () => {
    const { connections } = scripted((w) => (w === 'CLIENT ID' ? int(7) : bulk(client('7'))));
    const feature = redisMonitoringFeature({
      connections,
      targetOf: async () => target(),
      runProfileOf: async () => ({ name: 'Cache', target: target(), writeProtection: false })
    });
    const call = feature.cancelOperation(
      'r1',
      { clientId: '7', addr: '10.0.0.9:4000', action: 'kill' },
      new AbortController().signal
    );
    const error = await rejection(call);
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.message).toBe(OWN_CLIENT_TEXT);
  });
});

describe('redisMonitoringFeature, a failed kill', () => {
  it('answers with the server`s words, not "already ended"', async () => {
    const { connections } = scripted((w) =>
      w === 'CLIENT ID' ? int(42) : w.startsWith('CLIENT LIST') ? bulk(client('7')) : err('ERR no')
    );
    const feature = redisMonitoringFeature({
      connections,
      targetOf: async () => target(),
      runProfileOf: async () => ({ name: 'Cache', target: target(), writeProtection: false })
    });
    const error = await rejection(
      feature.cancelOperation(
        'r1',
        { clientId: '7', addr: '10.0.0.9:4000', action: 'kill' },
        new AbortController().signal
      )
    );
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.message).toContain('The server did not kill the client');
  });
});
