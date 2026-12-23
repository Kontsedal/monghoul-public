import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SSHConfig } from '@shared/connectionTypes';
import { HostKeyChangedError } from '@sidecar/platform/sshHostKey';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import {
  postgresDialHost,
  postgresTlsOptions
} from '@sidecar/providers/postgresql/client/postgresqlTls';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_SERVERS,
  FIXTURE_SSH,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import pg from 'pg';

/**
 * TLS and SSH. Each case connects with the settings `postgresTlsOptions` builds and reads
 * `pg_stat_ssl` for the session it got.
 */

const ROOT = REPO_ROOT;
const CA = readFileSync(join(ROOT, 'docker/postgresql/certs/ca.crt'), 'utf8');
const OTHER_CA = readFileSync(join(ROOT, 'docker/postgresql/certs/other-ca.crt'), 'utf8');
const up = await postgresFixtureUp();
/** The codes of a chain that does not verify; an identity error has another code. */
const CHAIN_ERRORS = [
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
];
const tunnels = new SSHTunnelService();

afterAll(async () => {
  await tunnels.closeAllTunnels();
});

/** Connects, answers whether the session uses TLS, and ends the client. */
async function tlsOf(config: pg.ClientConfig): Promise<boolean> {
  const client = new pg.Client(config);
  client.on('error', () => {});
  try {
    await client.connect();
    const { rows } = await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    return rows[0].ssl as boolean;
  } finally {
    await client.end().catch(() => {});
  }
}

for (const server of ['pg15', 'pg18'] as const) {
  describe.skipIf(!up)(`TLS directly on ${server}`, () => {
    const direct = (
      savedHost: string,
      caPem: string | undefined,
      mode = 'verify-full' as const
    ) => ({
      ...fixtureConfig(server),
      host: postgresDialHost(savedHost, false),
      ssl: postgresTlsOptions({ mode, savedHost, caPem })
    });

    it('verify-full with the profile CA connects by name and by IP', async () => {
      expect(await tlsOf(direct('localhost', CA))).toBe(true);
      expect(await tlsOf(direct('127.0.0.1', CA))).toBe(true);
    });

    it('verify-full refuses a certificate from a CA the profile does not trust', async () => {
      const error = await rejection<Error & { code?: string }>(
        tlsOf(direct('localhost', OTHER_CA))
      );
      expect(CHAIN_ERRORS).toContain(error.code ?? '');
      // Without a profile CA the runtime's trust store applies, and it does not hold the fixture CA.
      const bare = await rejection<Error & { code?: string }>(
        tlsOf(direct('127.0.0.1', undefined))
      );
      expect(CHAIN_ERRORS).toContain(bare.code ?? '');
    });

    /** Dials 127.0.0.1 but verifies `savedHost`, as a tunnel or a forwarder does. */
    const forwarded = (
      savedHost: string,
      caPem: string | undefined,
      mode: 'verify-full' | 'require'
    ) => ({
      ...fixtureConfig(server),
      host: '127.0.0.1',
      ssl: postgresTlsOptions({ mode, savedHost, caPem })
    });

    it('verify-full refuses a name or an IP the certificate does not name', async () => {
      expect(
        (await rejection(tlsOf(forwarded('db.example.com', CA, 'verify-full')))).message
      ).toMatch(/db\.example\.com/);
      expect((await rejection(tlsOf(forwarded('127.0.0.2', CA, 'verify-full')))).message).toMatch(
        /127\.0\.0\.2/
      );
    });

    it('require connects with TLS and checks nothing; disable uses plain TCP', async () => {
      expect(await tlsOf(forwarded('db.example.com', undefined, 'require'))).toBe(true);
      expect(await tlsOf(direct('127.0.0.1', undefined, 'disable' as never))).toBe(false);
    });

    it('pg puts the dial host into servername when it is a name (the reason for the IP dial)', async () => {
      // By name, pg overwrites a wrong servername with `localhost`, so the check passes.
      const byName = {
        ...fixtureConfig(server),
        host: 'localhost',
        ssl: { ca: CA, servername: 'wrong.example' }
      };
      expect(await tlsOf(byName)).toBe(true);
      // By IP, pg keeps the servername, and the check refuses it.
      const byIp = { ...byName, host: '127.0.0.1' };
      expect((await rejection(tlsOf(byIp))).message).toMatch(/wrong\.example/);
    });
  });
}

describe.skipIf(!up)('TLS through the SSH tunnel', () => {
  let ssh: SSHConfig;

  beforeAll(async () => {
    ssh = {
      enabled: true,
      host: '127.0.0.1',
      port: FIXTURE_SSH.port,
      username: FIXTURE_SSH.username,
      authMethod: 'password',
      password: FIXTURE_SSH.password,
      hostKey: await offeredHostKey(FIXTURE_SSH.port)
    };
  });

  it('refuses an SSH server whose host key is not the recorded one', async () => {
    const changed = { ...ssh, hostKey: { ...ssh.hostKey!, sha256: 'SHA256:not-the-recorded-key' } };
    const error = await rejection(tunnels.createTunnel(changed, 'postgres18', 5432));
    expect(error).toBeInstanceOf(HostKeyChangedError);
  });

  for (const server of ['pg15', 'pg18'] as const) {
    const savedHost = FIXTURE_SERVERS[server].serviceName;

    it(`${server}: verified against the original server name through the tunnel`, async () => {
      const tunnel = await tunnels.createTunnel(ssh, savedHost, 5432);
      try {
        const config = {
          ...fixtureConfig(server),
          host: postgresDialHost(savedHost, true),
          port: tunnel.localPort,
          ssl: postgresTlsOptions({ mode: 'verify-full', savedHost, caPem: CA })
        };
        expect(await tlsOf(config)).toBe(true);
        // A wrong identity through the same tunnel is refused.
        const wrong = {
          ...config,
          ssl: postgresTlsOptions({ mode: 'verify-full', savedHost: 'not-the-server', caPem: CA })
        };
        expect((await rejection(tlsOf(wrong))).message).toMatch(/not-the-server/);
      } finally {
        await tunnel.close();
      }
    });
  }

  it('one tunnel serves several clients, and closing it ends them', async () => {
    const tunnel = await tunnels.createTunnel(ssh, 'postgres18', 5432);
    const config = {
      ...fixtureConfig('pg18'),
      host: '127.0.0.1',
      port: tunnel.localPort,
      ssl: postgresTlsOptions({ mode: 'verify-full', savedHost: 'postgres18', caPem: CA })
    };
    const [a, b] = [new pg.Client(config), new pg.Client(config)];
    for (const client of [a, b]) client.on('error', () => {});
    try {
      await Promise.all([a.connect(), b.connect()]);
      const pids = await Promise.all(
        [a, b].map(
          async (client) => (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        )
      );
      expect(new Set(pids).size).toBe(2);
      await tunnel.close();
      const after = await rejection(a.query('SELECT 1'));
      expect(after.message).toMatch(/terminated|closed|ECONNRESET|not queryable/i);
    } finally {
      await tunnel.close();
      await Promise.all([a.end().catch(() => {}), b.end().catch(() => {})]);
    }
  });
});

describe.skipIf(!up)('channel binding', () => {
  /** The SASL mechanism pg chose, read from its connection at the initial response. */
  async function mechanismOf(
    server: 'pg15' | 'pg18',
    ssl: pg.ClientConfig['ssl']
  ): Promise<string> {
    const client = new pg.Client({ ...fixtureConfig(server), ssl, enableChannelBinding: true });
    const connection = (
      client as unknown as { connection: Record<string, (...args: unknown[]) => void> }
    ).connection;
    let chosen = '';
    const send = connection['sendSASLInitialResponseMessage']!.bind(connection);
    connection['sendSASLInitialResponseMessage'] = (mechanism: unknown, response: unknown) => {
      chosen = String(mechanism);
      send(mechanism, response);
    };
    try {
      await client.connect();
    } finally {
      await client.end().catch(() => {});
    }
    return chosen;
  }

  it('binds over TLS, and connects without a binding over plain TCP (so require cannot map)', async () => {
    for (const server of ['pg15', 'pg18'] as const) {
      const tls = postgresTlsOptions({ mode: 'verify-full', savedHost: 'localhost', caPem: CA });
      expect({ server, mechanism: await mechanismOf(server, tls) }).toEqual({
        server,
        mechanism: 'SCRAM-SHA-256-PLUS'
      });
      expect({ server, mechanism: await mechanismOf(server, false) }).toEqual({
        server,
        mechanism: 'SCRAM-SHA-256'
      });
    }
  });
});
