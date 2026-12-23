import { readFileSync } from 'node:fs';
import type { TCPSocketListener } from 'bun';
import { type ClientChannel, type ConnectConfig, Client as SSHClient } from 'ssh2';
import type { SSHConfig } from '../connections/connectionsModel';
import { logger } from './logger';
import { checkHostKey, type HostKeyError, hostKeyAlgorithms, hostKeyOf } from './sshHostKey';

/**
 * The per-connection state the local listener keeps beside each accepted socket.
 *
 * `Bun.listen<T>` types `socket.data` as `T`, which is the API's own place for this, so the state
 * is typed and cannot collide with a private field of Bun's `Socket`.
 *
 * The two fields are a state machine with two states, and the order matters. A MongoDB driver
 * sends its handshake before `forwardOut` has produced the SSH channel, so bytes arriving first
 * are buffered. Once the channel exists the buffer is flushed and set to `null`, which is what
 * says "everything from here goes straight to the stream".
 */
interface TunnelSocketState {
  /** Bytes received before the SSH channel existed. `null` once they have been flushed. */
  pending: Buffer[] | null;
  /** The SSH channel, once `forwardOut` has produced it. `null` until then. */
  stream: ClientChannel | null;
}

/** The local listener `Bun.listen` returns, carrying the state type its sockets hold. */
type TunnelServer = TCPSocketListener<TunnelSocketState>;

/** A single open SSH tunnel. */
export interface TunnelInfo {
  id: string;
  localPort: number;
  close: () => Promise<void>;
}

/** SSH tunnel manager contract; implemented by `SSHTunnelService`. */
export interface SSHTunnel {
  createTunnel(
    config: SSHConfig,
    remoteHost: string,
    remotePort: number,
    /** Aborts the handshake. Tearing down an ESTABLISHED tunnel stays the caller's job. */
    signal?: AbortSignal
  ): Promise<TunnelInfo>;
  closeTunnel(tunnelId: string): Promise<void>;
  closeAllTunnels(): Promise<void>;
  getActiveTunnelCount(): number;
}

/**
 * Closes the TCP connection of an aborted SSH client. Under Bun 1.4.3, `destroy()` on a socket
 * that wrote data (the SSH client writes its banner at once) leaves the connection open, so the
 * SSH server keeps it; `resetAndDestroy()` closes it.
 */
function resetSocketOf(client: SSHClient): void {
  const socket = (client as unknown as { _sock?: { resetAndDestroy?: () => void } })._sock;
  socket?.resetAndDestroy?.();
}

// Each tunnel listens on a port the system gives (port 0), so a port another process holds cannot
// fail a tunnel. This counter only keeps tunnel IDs distinct.
let nextTunnelNumber = 1;

export class SSHTunnelService implements SSHTunnel {
  private activeTunnels: Map<string, { client: SSHClient; server: TunnelServer }> = new Map();

  /**
   * `signal` cancels the handshake — the ssh2 client is destroyed, any local listener stopped and
   * the entry dropped from `activeTunnels`, and the promise rejects with `signal.reason`. Once the
   * tunnel has resolved the listener is gone: teardown of an established tunnel is the caller's
   * job (`TunnelInfo.close()`), not a signal that outlives this call.
   */
  async createTunnel(
    config: SSHConfig,
    remoteHost: string,
    remotePort: number,
    signal?: AbortSignal
  ): Promise<TunnelInfo> {
    return new Promise((resolveOuter, rejectOuter) => {
      if (signal?.aborted) {
        rejectOuter(signal.reason);
        return;
      }

      const client = new SSHClient();
      // The number keeps concurrent tunnels to the same host pair apart, so a second tunnel
      // cannot overwrite the first's activeTunnels entry and orphan it.
      const tunnelId = `${config.host}:${config.port}-${remoteHost}:${remotePort}#${nextTunnelNumber++}`;
      // Set when the listener is up: the port the system gave it.
      let localPort = 0;
      logger.info({ tunnelId }, 'Creating SSH tunnel');

      // ssh2 emits both 'ready' and 'error' on the same client, and the abort listener races
      // them, so every exit runs through these two: first one wins, and it detaches the signal.
      let settled = false;
      const detach = () => {
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const resolve = (info: TunnelInfo) => {
        if (settled) return;
        detach();
        resolveOuter(info);
      };
      const reject = (error: unknown) => {
        if (settled) return;
        detach();
        rejectOuter(error);
      };
      const onAbort = () => {
        if (settled) return;
        logger.info({ tunnelId }, 'SSH tunnel creation aborted');
        const active = this.activeTunnels.get(tunnelId);
        if (active) {
          try {
            active.server?.stop();
          } catch {}
          this.activeTunnels.delete(tunnelId);
        }
        try {
          // The socket first: `destroy()` lets go of it.
          resetSocketOf(client);
          client.destroy();
        } catch {}
        reject(signal?.reason);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      // The check of the server's host key. ssh2 calls the verifier
      // with the key in wire format during key exchange, before any authentication is sent. A
      // refusal ends the handshake, and ssh2 reports a generic 'Host denied' error; the error
      // that says why is kept here and rejected instead.
      let hostKeyError: HostKeyError | null = null;
      const recorded = config.hostKey;
      const serverHostKey = hostKeyAlgorithms(recorded);
      const sshConfig: ConnectConfig = {
        host: config.host,
        port: config.port,
        username: config.username,
        hostVerifier: (key: Buffer) => {
          hostKeyError = checkHostKey(
            { ...hostKeyOf(key), host: config.host, port: config.port },
            recorded
          );
          return hostKeyError === null;
        },
        ...(serverHostKey ? { algorithms: { serverHostKey } } : {})
      };

      if (config.authMethod === 'password' && config.password) {
        sshConfig.password = config.password;
      } else if (config.authMethod === 'privateKey' && config.privateKeyPath) {
        try {
          sshConfig.privateKey = readFileSync(config.privateKeyPath);
        } catch (error) {
          reject(new Error(`Failed to read private key: ${(error as Error).message}`));
          return;
        }
      } else {
        reject(new Error('SSH authentication method not configured properly'));
        return;
      }

      client.on('ready', () => {
        // Use Bun.listen — Node's net.createServer has data relay issues in Bun.
        // Key: buffer incoming data until forwardOut completes (MongoDB driver
        // sends handshake before the SSH channel is established).
        try {
          const server = Bun.listen<TunnelSocketState>({
            hostname: '127.0.0.1',
            port: 0,
            socket: {
              open(socket) {
                socket.data = { pending: [], stream: null };
                client.forwardOut(
                  '127.0.0.1',
                  localPort,
                  remoteHost,
                  remotePort,
                  (err: Error | undefined, stream: ClientChannel) => {
                    if (err) {
                      socket.end();
                      return;
                    }
                    for (const buffered of socket.data.pending ?? []) {
                      stream.write(buffered);
                    }
                    socket.data.pending = null;
                    socket.data.stream = stream;

                    stream.on('data', (data: Buffer) => socket.write(data));
                    stream.on('close', () => socket.end());
                    stream.on('error', () => socket.end());
                  }
                );
              },
              data(socket, data) {
                const { stream, pending } = socket.data;
                if (stream) {
                  stream.write(Buffer.from(data));
                } else {
                  pending?.push(Buffer.from(data));
                }
              },
              close(socket) {
                socket.data.stream?.end();
              },
              error(socket) {
                socket.data.stream?.end();
              }
            }
          });

          localPort = server.port;
          this.activeTunnels.set(tunnelId, { client, server });

          const tunnelInfo: TunnelInfo = {
            id: tunnelId,
            localPort,
            close: async () => {
              await this.closeTunnel(tunnelId);
            }
          };

          logger.info({ tunnelId, localPort }, 'SSH tunnel established');
          resolve(tunnelInfo);
        } catch (err) {
          logger.error({ tunnelId, error: (err as Error).message }, 'SSH tunnel server error');
          client.end();
          reject(new Error(`Failed to start local tunnel server: ${(err as Error).message}`));
        }
      });

      client.on('error', (err) => {
        if (hostKeyError) {
          // Counts and names only: the fingerprints are public, the host is the user's own.
          logger.warn({ tunnelId, code: hostKeyError.code }, 'SSH host key refused');
          reject(hostKeyError);
          return;
        }
        logger.error({ tunnelId, error: err.message }, 'SSH connection failed');
        reject(new Error(`SSH connection failed: ${err.message}`));
      });

      // Connect to SSH server. ssh2 throws synchronously for a config it cannot use (an unknown
      // algorithm name, a private key it cannot parse): `reject` detaches the abort listener,
      // which a throw out of this executor would leave on the signal. The text is the one the
      // 'error' event gives.
      try {
        client.connect(sshConfig);
      } catch (error) {
        try {
          client.destroy();
        } catch {}
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ tunnelId, error: message }, 'SSH connection failed');
        reject(new Error(`SSH connection failed: ${message}`));
      }
    });
  }

  async closeTunnel(tunnelId: string): Promise<void> {
    const tunnel = this.activeTunnels.get(tunnelId);
    if (!tunnel) return;

    if (tunnel.server) tunnel.server.stop();
    tunnel.client.end();
    this.activeTunnels.delete(tunnelId);
  }

  async closeAllTunnels(): Promise<void> {
    const count = this.activeTunnels.size;
    if (count > 0) {
      logger.info({ count }, 'Closing all SSH tunnels');
    }
    const promises = Array.from(this.activeTunnels.keys()).map((id) => this.closeTunnel(id));
    await Promise.all(promises);
  }

  getActiveTunnelCount(): number {
    return this.activeTunnels.size;
  }
}
