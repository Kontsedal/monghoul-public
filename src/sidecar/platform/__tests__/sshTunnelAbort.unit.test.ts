import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SSHConfig } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { rejection } from '@tests/helpers/rejection';

/**
 * RFC 5737 TEST-NET-1 — reserved for documentation and guaranteed not to route anywhere, so the
 * ssh2 handshake sits there until something cancels it. No SSH server is involved: these cases are
 * about the pre-ready abort path, which is exactly the state a hanging tunnel is stuck in.
 */
const UNREACHABLE: SSHConfig = {
  enabled: true,
  host: '192.0.2.1',
  port: 22,
  username: 'tester',
  authMethod: 'password',
  password: 'secret'
};

describe('SSHTunnelService.createTunnel — abort', () => {
  it('rejects immediately when the signal is already aborted', async () => {
    const service = new SSHTunnelService();
    const controller = new AbortController();
    controller.abort(new Error('Connection cancelled'));

    const error = await rejection(
      service.createTunnel(UNREACHABLE, '10.0.0.1', 27017, controller.signal)
    );
    expect(error.message).toContain('Connection cancelled');
    expect(service.getActiveTunnelCount()).toBe(0);
  });

  it('rejects with the abort reason while the handshake is still in flight', async () => {
    const service = new SSHTunnelService();
    const controller = new AbortController();

    const tunnel = service.createTunnel(UNREACHABLE, '10.0.0.1', 27017, controller.signal);
    controller.abort(new Error('Connection cancelled'));

    const error = await rejection(tunnel);
    expect(error.message).toContain('Connection cancelled');
    // The ssh2 client was destroyed and nothing was left registered to leak.
    expect(service.getActiveTunnelCount()).toBe(0);
  });

  it('detaches the abort listener when ssh2 refuses the config synchronously', async () => {
    // A private key ssh2 cannot parse: `client.connect` throws before it dials anything.
    const dir = mkdtempSync(join(tmpdir(), 'ssh-key-'));
    const keyPath = join(dir, 'id_bad');
    writeFileSync(keyPath, 'this is not a private key');
    const service = new SSHTunnelService();
    const controller = new AbortController();
    let listeners = 0;
    const signal = controller.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...args: Parameters<typeof add>) => {
      listeners += 1;
      add(...args);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      listeners -= 1;
      remove(...args);
    }) as typeof signal.removeEventListener;
    try {
      const error = await rejection(
        service.createTunnel(
          {
            ...UNREACHABLE,
            authMethod: 'privateKey',
            password: undefined,
            privateKeyPath: keyPath
          },
          '10.0.0.1',
          27017,
          signal
        )
      );
      expect(error.message).toStartWith('SSH connection failed: ');
      expect(listeners).toBe(0);
      expect(service.getActiveTunnelCount()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores an abort that arrives after the handshake already failed', async () => {
    const service = new SSHTunnelService();
    const controller = new AbortController();

    // No auth material at all — the service rejects synchronously, before ssh2 is even dialled.
    const tunnel = service.createTunnel(
      { ...UNREACHABLE, authMethod: 'password', password: undefined },
      '10.0.0.1',
      27017,
      controller.signal
    );
    const error = await rejection(tunnel);
    expect(error.message).toContain('SSH authentication method not configured properly');

    // First settle wins: aborting afterwards must not produce a second, unhandled rejection.
    controller.abort(new Error('Connection cancelled'));
    expect(service.getActiveTunnelCount()).toBe(0);
  });
});
