import { afterEach, describe, expect, it } from 'bun:test';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';

/**
 * The live tests' proxy in front of a fake server that keeps the bytes it gets: the command names
 * come from whole RESP arrays, and the `resp2` mode answers HELLO and forwards the commands of its
 * chunk.
 */

const resp = (...args: string[]) =>
  `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;

let opened: { server: Server; proxy: RedisLossyProxy; client: Socket } | null = null;

afterEach(async () => {
  if (!opened) return;
  opened.client.destroy();
  await opened.proxy.close();
  await new Promise<void>((resolve) => opened?.server.close(() => resolve()));
  opened = null;
});

/** Waits up to 2 s for `ok` to be true. */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
}

async function open(
  mode: 'pass' | 'resp2' | 'hold' | 'lose-reply',
  match: { hold?: RegExp; lose?: RegExp } = {}
) {
  let got = '';
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      got += chunk.toString('latin1');
      // A reply for the modes that drop or hold one; the other cases read the client's side only.
      if (mode === 'hold' || mode === 'lose-reply') socket.write('+OK\r\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const proxy = await startRedisProxy({ host: '127.0.0.1', port }, { mode, ...match });
  const client = connect(proxy.port, '127.0.0.1');
  await new Promise<void>((resolve) => client.once('connect', () => resolve()));
  let answered = '';
  client.on('data', (chunk) => {
    answered += chunk.toString('latin1');
  });
  opened = { server, proxy, client };
  return { proxy, client, got: () => got, answered: () => answered };
}

describe('the lossy proxy', () => {
  it('resp2: answers HELLO and forwards a command sent in the same chunk', async () => {
    const t = await open('resp2');
    t.client.write(resp('HELLO', '3') + resp('PING'));
    await until(() => t.got().length > 0 && t.answered().length > 0);
    expect(t.answered()).toBe("-ERR unknown command 'HELLO'\r\n");
    expect(t.got()).toBe(resp('PING'));
    expect(t.proxy.commands).toEqual(['HELLO', 'PING']);
  });

  it('counts a command name split across two chunks once, and no array inside a value', async () => {
    const t = await open('pass');
    const ping = resp('PING');
    t.client.write(ping.slice(0, 11));
    await until(() => t.got().length === 11);
    t.client.write(ping.slice(11) + resp('SET', 'k', resp('FOO')));
    await until(() => t.proxy.commands.length === 2);
    expect(t.proxy.commands).toEqual(['PING', 'SET']);
    expect(t.got()).toBe(ping + resp('SET', 'k', resp('FOO')));
  });

  it('hold matches a command split across two chunks, and keeps the next ones behind it', async () => {
    const t = await open('hold', { hold: /\r\nSET\r\n/ });
    const set = resp('SET', 'k', 'v');
    // The split falls inside "\r\nSET\r\n": no chunk holds the whole name.
    t.client.write(set.slice(0, 10));
    // Two chunks at the proxy: the second goes once the first arrived.
    await new Promise((resolve) => setTimeout(resolve, 50));
    t.client.write(set.slice(10) + resp('PING'));
    await until(() => t.proxy.commands.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.proxy.held()).toBe(1);
    expect(t.got()).toBe('');
    t.proxy.release();
    await until(() => t.got().length === set.length + resp('PING').length);
    expect(t.got()).toBe(set + resp('PING'));
  });

  it('lose-reply sends a split command whole and drops its reply', async () => {
    const t = await open('lose-reply', { lose: /\r\nSET\r\n/ });
    const set = resp('SET', 'k', 'v');
    t.client.write(set.slice(0, 10));
    // Two chunks at the proxy: the second goes once the first arrived.
    await new Promise((resolve) => setTimeout(resolve, 50));
    t.client.write(set.slice(10));
    await until(() => t.got() === set);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.got()).toBe(set);
    expect(t.proxy.lost()).toBe(1);
    expect(t.answered()).toBe('');
  });

  it('resp2: a command split across two chunks reaches the server whole', async () => {
    const t = await open('resp2');
    const set = resp('SET', 'k', 'v');
    t.client.write(set.slice(0, 9));
    t.client.write(set.slice(9));
    await until(() => t.got().length === set.length);
    expect(t.got()).toBe(set);
    expect(t.proxy.commands).toEqual(['SET']);
  });
});
