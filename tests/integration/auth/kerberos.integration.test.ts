import { beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_KERBEROS;

/**
 * Skipped unless the Kerberos/KDC containers is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(PORT);

describe.skipIf(!SERVICE_UP)('Kerberos (GSSAPI) authentication', () => {
  beforeAll(async () => {
    // Kerberos container is slow to initialize (KDC + keytab + mongod)
    await waitForMongo(PORT, undefined, 60000);
  }, 120000);

  it('should authenticate with Kerberos (GSSAPI) via mongosh', () => {
    // status === null with empty stdout/stderr means spawn itself failed —
    // typically a transient docker daemon contention when many integration
    // test files race to call `docker exec` concurrently. Retry once.
    let result = runDockerExec();
    if (result.status === null) {
      Bun.sleepSync(500);
      result = runDockerExec();
    }

    const output = (result.stdout || '').trim();
    // Not printed on success: the failure path below already carries the full stdout/stderr in
    // its error, so an unconditional log only added `Password for testuser@TEST.LOCAL:` to
    // every green run.

    if (result.status !== 0) {
      throw new Error(
        `Kerberos test failed (exit ${result.status}): stdout=${result.stdout} stderr=${result.stderr}`
      );
    }
    expect(output).toContain('"ok":1');
  });

  /**
   * The APP's own Kerberos path, which the case above does not touch.
   *
   * That one runs `mongosh` inside the container. It proves the KDC and the server work and says
   * nothing about Monghoul: not `KerberosAuthStrategy`, not the option shape, not whether the
   * optional `kerberos` peer is installed and loadable in this process.
   *
   * A real login cannot be asserted here, because the ticket would have to be in the HOST's
   * credential cache and the KDC lives in a container. So this pins everything up to the ticket,
   * the way `awsIam.integration.test.ts` pins everything up to AWS STS:
   *
   * - the options the strategy builds are ACCEPTED by the driver's parser,
   * - the native `kerberos` module is present and reached, which a missing peer would fail
   *   instead with `MongoMissingDependencyError`,
   * - and the failure comes from the OS credential store rather than from the driver.
   *
   * The message is platform-specific (Windows SSPI says "No credentials are available in the
   * security package", MIT krb5 words it differently), so the assertion is about which side
   * answered, not about the words.
   */
  it("builds options the driver accepts, and reaches the host's credential store", async () => {
    const connection: ConnectionData = {
      id: 'test-kerberos-app',
      uri: `mongodb://localhost:${PORT}`,
      name: 'Kerberos through the app',
      authMethod: 'kerberos',
      username: 'testuser@TEST.LOCAL',
      kerberosServiceName: 'mongodb',
      // Without it the driver retries server selection for 30s before surfacing the failure.
      timeout: 5000
    };

    const options = buildMongoClientOptions(connection);
    expect(options.authMechanism).toBe('GSSAPI');
    expect(options.authSource).toBe('$external');
    expect(options.authMechanismProperties?.['SERVICE_NAME']).toBe('mongodb');

    const clientFactory = new MongoClientFactory(new SSHTunnelService());
    const client = await clientFactory.createClient(connection);
    const error = await rejection(client.db('admin').command({ ping: 1 }));
    await client.close().catch(() => {});

    // A missing optional peer is the failure this half exists to catch.
    expect(error.message).not.toContain('Optional module');
    // And the driver must not have refused the options before the wire.
    expect(error.constructor.name).not.toBe('MongoAPIError');
    expect(error.constructor.name).not.toBe('MongoParseError');
  }, 40000);

  function runDockerExec() {
    // Use spawnSync with args array to avoid shell interpretation of $external
    return spawnSync(
      'docker',
      [
        'exec',
        // DIAGNOSTIC. Where this case fails (it can fail on CI while it passes locally), `kinit`
        // succeeds and mongosh answers "Authentication failed", which says nothing about WHICH
        // principal was requested or why the KDC refused. `KRB5_TRACE` makes libkrb5 print the
        // service principal it builds, the enctypes it offers and the KDC's actual error, all to
        // stderr, which the failure path below already includes in its message.
        //
        // Costs nothing where the test passes: the trace goes to stderr and stderr is only read
        // when `status !== 0`.
        '--env',
        'KRB5_TRACE=/dev/stderr',
        'monghoul-test-kerberos',
        'bash',
        '-c',
        // Single string passed directly to bash — no outer shell to expand $external
        "echo testpass | kinit testuser@TEST.LOCAL && mongosh --host mongodb-kerberos --authenticationMechanism GSSAPI --authenticationDatabase \\$external -u testuser@TEST.LOCAL --eval 'JSON.stringify(db.adminCommand({ping: 1}))'"
      ],
      { encoding: 'utf-8', timeout: 30000 }
    );
  }
});
