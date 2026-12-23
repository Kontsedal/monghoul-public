import { describe, expect, it } from 'bun:test';
import type { ConnectionData, SSHConfig } from '@sidecar/connections/connectionsModel';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';

/**
 * A worker thread builds its own `MongoClient` from a URI string and cannot open an SSH tunnel.
 * Handing the worker the stored URI would name the remote host, which is the host the tunnel
 * exists because nobody can reach. The operation would then fail on a tunnelled connection as a
 * connection timeout rather than as anything naming the cause.
 *
 * `resolveUri` opens the tunnel in this process and returns `127.0.0.1:<localPort>`, which a
 * thread in this process can dial.
 */

const SSH: SSHConfig = {
  enabled: true,
  host: 'bastion.example.com',
  port: 22,
  username: 'tester',
  authMethod: 'password',
  password: 'secret'
};

function connection(over: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'c1',
    name: 'Remote',
    uri: 'mongodb://user:pw@192.0.2.7:27017/?authSource=admin',
    ...over
  } as ConnectionData;
}

/** Records what it was asked to tunnel, and answers with a fixed local port. */
function tunnelSpy(localPort = 51234) {
  const calls: Array<{ host: string; port: number }> = [];
  const closed: string[] = [];
  const manager: SSHTunnel = {
    createTunnel: async (_config: SSHConfig, host: string, port: number) => {
      calls.push({ host, port });
      return {
        id: `tunnel-${host}:${port}`,
        localPort,
        close: async () => {
          closed.push(`tunnel-${host}:${port}`);
        }
      };
    },
    closeTunnel: async (id: string) => {
      closed.push(id);
    },
    closeAllTunnels: async () => {},
    getActiveTunnelCount: () => 0
  } as unknown as SSHTunnel;
  return { manager, calls, closed };
}

describe('MongoClientFactory.resolveUri — the URI a worker is given', () => {
  it('sends the worker to the tunnel, not to the host the tunnel exists for', async () => {
    const { manager, calls } = tunnelSpy(51234);
    const factory = new MongoClientFactory(manager);

    const { uri } = await factory.resolveUri(connection({ sshConfig: SSH }));

    expect(uri).toContain('127.0.0.1:51234');
    expect(uri).not.toContain('192.0.2.7');
    // The tunnel was asked for the address in the STORED uri, which is the remote one.
    expect(calls).toEqual([{ host: '192.0.2.7', port: 27017 }]);
  });

  it('keeps the credential and the rest of the URI while moving the host', async () => {
    const { manager } = tunnelSpy(51234);
    const factory = new MongoClientFactory(manager);

    const { uri } = await factory.resolveUri(connection({ sshConfig: SSH }));

    expect(uri).toContain('user:pw@');
    expect(uri).toContain('authSource=admin');
  });

  it('closes the tunnel it opened, and only then', async () => {
    const { manager, closed } = tunnelSpy();
    const factory = new MongoClientFactory(manager);

    const { close } = await factory.resolveUri(connection({ sshConfig: SSH }));
    expect(closed).toEqual([]);

    await close();
    expect(closed).toEqual(['tunnel-192.0.2.7:27017']);
  });

  it('opens nothing when the connection has no SSH config', async () => {
    const { manager, calls, closed } = tunnelSpy();
    const factory = new MongoClientFactory(manager);

    const { uri, close } = await factory.resolveUri(connection());
    await close();

    expect(uri).toContain('192.0.2.7:27017');
    expect(calls).toEqual([]);
    expect(closed).toEqual([]);
  });

  /** `enabled: false` with a host filled in is what a connection looks like after a user unticks it. */
  it('opens nothing when SSH is configured but switched off', async () => {
    const { manager, calls } = tunnelSpy();
    const factory = new MongoClientFactory(manager);

    const { uri } = await factory.resolveUri(connection({ sshConfig: { ...SSH, enabled: false } }));

    expect(uri).toContain('192.0.2.7:27017');
    expect(calls).toEqual([]);
  });

  /**
   * The same guard `createClient` carries. An abort that lands between the tunnel resolving and
   * the caller taking it leaves an established tunnel nobody will ever close.
   */
  it('closes the tunnel and throws when the signal aborted while it was coming up', async () => {
    const controller = new AbortController();
    const closed: string[] = [];
    const manager = {
      createTunnel: async () => {
        controller.abort(new Error('Connection cancelled'));
        return {
          id: 'tunnel-late',
          localPort: 51234,
          close: async () => {
            closed.push('tunnel-late');
          }
        };
      },
      closeTunnel: async () => {},
      closeAllTunnels: async () => {},
      getActiveTunnelCount: () => 0
    } as unknown as SSHTunnel;

    const factory = new MongoClientFactory(manager);
    const error = await rejection(
      factory.resolveUri(connection({ sshConfig: SSH }), controller.signal)
    );

    expect(error.message).toContain('Connection cancelled');
    expect(closed).toEqual(['tunnel-late']);
  });
});
