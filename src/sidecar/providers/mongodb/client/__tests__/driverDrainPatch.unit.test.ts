import { describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { Duplex } from 'node:stream';

/**
 * `patches/mongodb@<version>.patch`. The driver waits for `drain` after a write the socket could not
 * take whole. Under Bun a lost connection then closes the socket with no `error`, and without the
 * patch that wait never ends: the import, copy or query stays "running" for good.
 */
interface DriverConnection {
  command(ns: unknown, command: object): Promise<unknown>;
  listenerCount(event: string): number;
}
const require = createRequire(import.meta.url);
const { Connection } = require('mongodb/lib/cmap/connection.js') as {
  Connection: new (stream: Duplex, options: object) => DriverConnection;
};
const { ns } = require('mongodb/lib/utils.js') as { ns(name: string): unknown };

/** A socket whose buffer is always full, so each write waits for a `drain`. */
class FullSocket extends Duplex {
  override _read() {}
  setTimeout() {}
  override write(): boolean {
    return false;
  }
}

const connectionOver = (socket: FullSocket) =>
  new Connection(socket, { id: 1, generation: 0, hostAddress: 'localhost:27017' });

const outcomeOf = (run: Promise<unknown>) =>
  Promise.race([
    run.then(
      () => 'answered',
      (error: Error) => `${error.name}: ${error.message}`
    ),
    Bun.sleep(1000).then(() => 'still waiting')
  ]);

describe('the MongoDB driver patch', () => {
  it('a command that waits for drain fails when the socket closes with no error', async () => {
    const socket = new FullSocket();
    const run = connectionOver(socket).command(ns('app.$cmd'), { ping: 1 });
    setTimeout(() => socket.emit('close'), 10);
    expect(await outcomeOf(run)).toMatch(/^MongoNetworkError: connection .* closed$/);
  });

  it('a drained write leaves no listener behind', async () => {
    const socket = new FullSocket();
    const connection = connectionOver(socket);
    const before = connection.listenerCount('close');
    const run = connection.command(ns('app.$cmd'), { ping: 1 });
    await Bun.sleep(10);
    expect(connection.listenerCount('close')).toBe(before + 1);
    socket.emit('drain');
    await Bun.sleep(10);
    expect(connection.listenerCount('close')).toBe(before);
    socket.emit('close');
    expect(await outcomeOf(run)).toMatch(/^MongoNetworkError: connection .* closed$/);
  });
});
