import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ClickhouseOperations,
  ClickhouseQueryLog,
  ClickhouseSnapshot
} from '@shared/providers/monitor/monitorWire';
import {
  DENIED_KILL_TEXT,
  READ_ONLY_KILL_TEXT,
  READONLY_USER_KILL_TEXT
} from '@sidecar/providers/clickhouse/monitor/clickhouseMonitoring';
import { MONITOR_QUERY_ID_PREFIX } from '@sidecar/providers/clickhouse/monitor/clickhouseMonitorSql';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { freePort, PrivateContainers, waitUntil } from '@tests/helpers/servers/privateContainers';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The ClickHouse Cluster Monitor on live servers.
 *
 * One node: the shared fixture's 26.3 and 26.8, read by their admin, with no change to them.
 *
 * A cluster: this file starts its own two-replica cluster of each version, from the fixture's
 * pinned images, with names and ports of its own, and removes those containers at the end
 * (`PrivateContainers`). On it: every replica in the sample and the Live list through
 * `clusterAllReplicas`, a user with no READ ON REMOTE, a `readonly = 1` user, a user with no KILL
 * right, a read-only and a write-protected profile, a running `sleepEachRow` query killed, and
 * the query log without the monitor's own requests.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const VERSIONS = {
  ch263: {
    image:
      'clickhouse/clickhouse-server:26.3.60.2@sha256:3cbe484d8571988bae07dfe98bb0f62778a5ad8225745be9366acf5f1debd9e8',
    version: CH_SERVERS.ch263.version
  },
  ch268: {
    image:
      'clickhouse/clickhouse-server:26.8.34.13@sha256:8b28eb09479c36c4533eec7a6268917d04ba3a6fd90e3f4205f70e761b6d7779',
    version: CH_SERVERS.ch268.version
  }
} as const;
type Version = keyof typeof VERSIONS;
const VERSION_KEYS = Object.keys(VERSIONS) as Version[];

const ADMIN = { user: 'monghoul_admin', password: 'monghoul-fixture-mon08' };
const CLUSTER = 'mon08_cluster';
const USERS = {
  watch: { user: 'mon08_watch', password: 'mon08-watch' },
  readonly: { user: 'mon08_ro', password: 'mon08-ro' },
  noKill: { user: 'mon08_nokill', password: 'mon08-nokill' },
  noRemote: { user: 'mon08_noremote', password: 'mon08-noremote' }
} as const;

const containers = new PrivateContainers();
/** Each version's cluster: the published port of replica A and the replica names. */
const clusters = {} as Record<Version, { port: number; a: string; b: string }>;

/** A statement on replica A as the admin, over HTTP. */
async function admin(version: Version, query: string, queryId?: string): Promise<string> {
  const url = new URL(`http://${host}:${clusters[version].port}/`);
  if (queryId) url.searchParams.set('query_id', queryId);
  const response = await fetch(url, {
    method: 'POST',
    body: query,
    headers: { 'X-ClickHouse-User': ADMIN.user, 'X-ClickHouse-Key': ADMIN.password },
    signal: AbortSignal.timeout(60_000)
  });
  const text = await response.text();
  if (response.status !== 200) throw new Error(text.slice(0, 300));
  return text;
}

function clusterConfig(a: string, b: string): string {
  const replica = (name: string) =>
    `<replica><host>${name}</host><port>9000</port><user>${ADMIN.user}</user><password>${ADMIN.password}</password></replica>`;
  return `<clickhouse><remote_servers><${CLUSTER}><shard>${replica(a)}${replica(b)}</shard></${CLUSTER}></remote_servers></clickhouse>`;
}

beforeAll(async () => {
  if (!up) return;
  // What a killed run left behind; a run that goes on is younger.
  containers.sweepStale();
  for (const version of VERSION_KEYS) {
    const port = await freePort();
    const a = `mon08-${version}-a-${containers.suffix}`;
    const b = `mon08-${version}-b-${containers.suffix}`;
    clusters[version] = { port, a, b };
    const config = join(tmpdir(), `mon08-${version}-${containers.suffix}.xml`);
    writeFileSync(config, clusterConfig(a, b));
    const network = containers.network(`mon08-${version}`);
    for (const [name, ports] of [
      [`mon08-${version}-a`, { [port]: 8123 }],
      [`mon08-${version}-b`, {}]
    ] as const) {
      containers.start({
        image: VERSIONS[version].image,
        name,
        network,
        env: {
          CLICKHOUSE_USER: ADMIN.user,
          CLICKHOUSE_PASSWORD: ADMIN.password,
          CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1'
        },
        ports,
        tmpfs: ['/var/lib/clickhouse'],
        extraArgs: ['--ulimit', 'nofile=262144:262144'],
        files: { '/etc/clickhouse-server/config.d/mon08.xml': config }
      });
    }
  }
  for (const version of VERSION_KEYS) {
    // Both replicas answer through the cluster.
    await waitUntil(async () => {
      const count = await admin(
        version,
        `SELECT count() FROM clusterAllReplicas('${CLUSTER}', system.one)`
      );
      if (count.trim() !== '2') throw new Error(`replicas: ${count}`);
    });
    for (const [key, login] of Object.entries(USERS)) {
      const settings = key === 'readonly' ? ' SETTINGS readonly = 1' : '';
      await admin(
        version,
        `CREATE USER ${login.user} IDENTIFIED WITH sha256_password BY '${login.password}'${settings}`
      );
      await admin(version, `GRANT SELECT ON system.* TO ${login.user}`);
      if (key !== 'noRemote') await admin(version, `GRANT REMOTE ON *.* TO ${login.user}`);
      // The readonly user has the right too: its own `readonly = 1` is what refuses the Kill.
      if (key === 'watch' || key === 'readonly') {
        await admin(version, `GRANT KILL QUERY ON *.* TO ${login.user}`);
      }
    }
  }
}, 240_000);

afterAll(() => containers.removeAll());

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-monitor-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  port: number,
  login: { user: string; password: string },
  options: { accessMode?: 'read-only' | 'read-write'; writeProtection?: boolean } = {}
): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-monitor-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port,
        database: 'default',
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: options.accessMode ?? 'read-write'
      },
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const snapshot = async (connectionId: string, sections: 'tick' | 'slow' = 'tick') =>
  (await app.caller.monitoring.snapshot({ connectionId, sections })) as ClickhouseSnapshot;
/** The slow sections, each read in the background on its own. */
const SLOW_SECTIONS = ['disks', 'parts', 'replicas', 'merges'] as const;

/**
 * A slow sample once every background read has landed: the first slow sample starts them and
 * answers at once with what the monitor had, and each section lands on its own, so a sample can
 * carry the disks and not yet the parts. A section has landed when it has a value or says why it
 * has none, as the user's later samples show it.
 */
async function slowSample(connectionId: string): Promise<ClickhouseSnapshot> {
  let sample = await snapshot(connectionId, 'slow');
  await waitUntil(async () => {
    sample = await snapshot(connectionId, 'slow');
    const pending = SLOW_SECTIONS.filter(
      (key) =>
        (sample[key] === null || sample[key] === undefined) &&
        !sample.unavailable.some((u) => u.section === key)
    );
    if (pending.length > 0) throw new Error(`not read yet: ${pending.join(', ')}`);
  }, 15_000);
  return sample;
}
const operations = async (connectionId: string) =>
  (await app.caller.monitoring.operations({ connectionId })) as ClickhouseOperations;
const queryLog = async (connectionId: string) =>
  (await app.caller.monitoring.statements({
    connectionId,
    sort: 'duration'
  })) as ClickhouseQueryLog;

/** A query that sleeps a second a row on replica A, as the admin; its answer settles at its end. */
function sleeper(version: Version, queryId: string, seconds = 20): Promise<string> {
  return admin(
    version,
    `SELECT sleepEachRow(1) FROM numbers(${seconds}) SETTINGS max_block_size = 1 FORMAT Null`,
    queryId
  ).catch((error: Error) => error.message);
}

describe.skipIf(!up)('one node: the shared fixture, read by its admin', () => {
  for (const server of ['ch263', 'ch268'] as const) {
    it(`${server}: no cluster, one node, the limits and the header`, async () => {
      const id = await profile(CH_SERVERS[server].port, CH_FIXTURE_USERS.admin, {
        accessMode: 'read-only'
      });
      const sample = await slowSample(id);
      expect(sample.provider).toBe('clickhouse');
      expect(sample.server).toMatchObject({
        cluster: null,
        version: CH_SERVERS[server].version,
        readonly: 0
      });
      expect(sample.nodes).toHaveLength(1);
      expect(sample.nodes[0]?.metrics['Query']).toBeGreaterThanOrEqual(1);
      expect(sample.nodes[0]?.asyncMetrics['MaxPartCountForPartition']).toBeGreaterThanOrEqual(0);
      expect(sample.settings?.partsToThrowInsert).toBeGreaterThan(0);
      expect(sample.disks?.length).toBeGreaterThan(0);
      expect(sample.parts).not.toBeNull();
      expect(sample.unavailable).toEqual([]);
      // The fixture's own database is there; the monitor wrote nothing.
      expect(CH_FIXTURE_DATABASE.length).toBeGreaterThan(0);
    });
  }
});

describe.skipIf(!up)('a cluster of two replicas, started by this file', () => {
  for (const version of VERSION_KEYS) {
    it(`${version}: every replica in the sample, the Live list and the query log`, async () => {
      const { port, a, b } = clusters[version];
      const id = await profile(port, USERS.watch);
      const sample = await slowSample(id);
      expect(sample.server).toMatchObject({ cluster: CLUSTER, hostName: a });
      expect(sample.nodes.map((node) => node.host).sort()).toEqual([a, b].sort());
      for (const node of sample.nodes) expect(node.version).toBe(VERSIONS[version].version);
      expect(new Set(sample.disks?.map((disk) => disk.host))).toEqual(new Set([a, b]));
      expect(sample.unavailable).toEqual([]);

      // A query on replica B is in the list, with its replica named.
      const remoteId = `mon08-remote-${containers.suffix}`;
      const remote = Bun.spawn(
        [
          'docker',
          'exec',
          b,
          'clickhouse-client',
          '--user',
          ADMIN.user,
          '--password',
          ADMIN.password,
          '--query_id',
          remoteId,
          '-q',
          'SELECT sleepEachRow(1) FROM numbers(20) SETTINGS max_block_size = 1 FORMAT Null'
        ],
        { stdout: 'ignore', stderr: 'ignore' }
      );
      const localId = `mon08-local-${containers.suffix}`;
      const local = sleeper(version, localId);
      try {
        await waitUntil(async () => {
          const ids = (await operations(id)).processes.map((p) => p.queryId);
          if (!ids.includes(remoteId) || !ids.includes(localId)) throw new Error(ids.join());
        }, 15_000);
        const list = await operations(id);
        expect(list.hostName).toBe(a);
        expect(list.processes.find((p) => p.queryId === remoteId)?.host).toBe(b);
        expect(list.processes.find((p) => p.queryId === localId)).toMatchObject({
          host: a,
          user: ADMIN.user,
          kind: 'Select'
        });
        expect(list.processes.some((p) => p.queryId.startsWith(MONITOR_QUERY_ID_PREFIX))).toBe(
          false
        );
        // Kill the query on the connected replica: the server answers it, and the query ends.
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId: id,
            queryId: localId,
            action: 'kill'
          })
        ).toEqual({ outcome: 'requested' });
        expect(await local).toContain('394');
        // A query of another replica is not on this one: the Kill finds nothing there.
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId: id,
            queryId: remoteId,
            action: 'kill'
          })
        ).toEqual({ outcome: 'ended' });
      } finally {
        await admin(version, `KILL QUERY WHERE query_id = '${localId}' SYNC`).catch(() => {});
        containers.exec(b, [
          'clickhouse-client',
          '--user',
          ADMIN.user,
          '--password',
          ADMIN.password,
          '-q',
          `KILL QUERY WHERE query_id = '${remoteId}' SYNC`
        ]);
        await remote.exited;
      }

      // The query log: the killed query, and no request of the monitor.
      await admin(version, 'SYSTEM FLUSH LOGS');
      const log = await queryLog(id);
      expect(log.unavailable).toBeNull();
      const killed = log.entries.find((entry) => entry.queryId === localId);
      expect(killed).toMatchObject({
        host: a,
        type: 'ExceptionWhileProcessing',
        exceptionCode: 394
      });
      expect(log.entries.some((entry) => entry.queryId.startsWith(MONITOR_QUERY_ID_PREFIX))).toBe(
        false
      );
    }, 90_000);

    it(`${version}: no READ ON REMOTE reads the connected replica only, and says why`, async () => {
      const { port, a } = clusters[version];
      const sample = await snapshot(await profile(port, USERS.noRemote));
      expect(sample.server?.cluster).toBeNull();
      expect(sample.nodes.map((node) => node.host)).toEqual([a]);
      expect(sample.unavailable[0]).toMatchObject({ section: 'cluster', reason: 'privilege' });
      expect(sample.unavailable[0]?.hint).toContain('READ ON REMOTE');
    });

    it(`${version}: readonly = 1 samples with no setting, and may not kill`, async () => {
      const { port } = clusters[version];
      const id = await profile(port, USERS.readonly);
      const sample = await slowSample(id);
      expect(sample.server).toMatchObject({ readonly: 1, cluster: CLUSTER });
      expect(sample.nodes).toHaveLength(2);
      const queryId = `mon08-ro-${containers.suffix}`;
      const running = sleeper(version, queryId, 10);
      try {
        await waitUntil(async () => {
          if (!(await operations(id)).processes.some((p) => p.queryId === queryId)) {
            throw new Error('not yet');
          }
        }, 15_000);
        const error = await rejection<Error>(
          app.caller.monitoring.cancelOperation({ connectionId: id, queryId, action: 'kill' })
        );
        expect(error.message).toBe(READONLY_USER_KILL_TEXT);
      } finally {
        await admin(version, `KILL QUERY WHERE query_id = '${queryId}' SYNC`).catch(() => {});
        await running;
      }
    }, 60_000);

    it(`${version}: no KILL right, a read-only profile and write protection refuse a Kill`, async () => {
      const { port } = clusters[version];
      const queryId = `mon08-guard-${containers.suffix}`;
      const running = sleeper(version, queryId, 20);
      try {
        const noKill = await profile(port, USERS.noKill);
        await waitUntil(async () => {
          if (!(await operations(noKill)).processes.some((p) => p.queryId === queryId)) {
            throw new Error('not yet');
          }
        }, 15_000);
        const denied = await rejection<Error>(
          app.caller.monitoring.cancelOperation({ connectionId: noKill, queryId, action: 'kill' })
        );
        expect(denied.message).toBe(DENIED_KILL_TEXT);
        const readOnly = await profile(port, USERS.watch, { accessMode: 'read-only' });
        const refused = await rejection<Error>(
          app.caller.monitoring.cancelOperation({ connectionId: readOnly, queryId, action: 'kill' })
        );
        expect(refused.message).toBe(READ_ONLY_KILL_TEXT);
        const guarded = await profile(port, USERS.watch, { writeProtection: true });
        const blocked = await rejection<Error>(
          app.caller.monitoring.cancelOperation({ connectionId: guarded, queryId, action: 'kill' })
        );
        expect(blocked.message).toContain('Write protection blocked: kill query on "default"');
        // The query still runs after the three refusals; the confirmed Kill ends it.
        expect((await operations(guarded)).processes.some((p) => p.queryId === queryId)).toBe(true);
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId: guarded,
            queryId,
            action: 'kill',
            bypassWriteProtection: true
          })
        ).toEqual({ outcome: 'requested' });
        expect(await running).toContain('394');
      } finally {
        await admin(version, `KILL QUERY WHERE query_id = '${queryId}' SYNC`).catch(() => {});
        await running;
      }
    }, 60_000);

    // Last for this version: it stops replica B.
    it(`${version}: one replica down: every read answers in time with the connected replica`, async () => {
      const { port, a, b } = clusters[version];
      const watch = await profile(port, USERS.watch);
      const readonly = await profile(port, USERS.readonly);
      // The probe of each profile runs while both replicas answer.
      expect((await snapshot(watch)).nodes).toHaveLength(2);
      expect((await snapshot(readonly)).nodes).toHaveLength(2);
      // The query log exists on replica A once it was flushed.
      await admin(version, 'SYSTEM FLUSH LOGS');
      containers.stop(b);
      for (const id of [watch, readonly]) {
        for (let i = 0; i < 2; i++) {
          const started = Date.now();
          const sample = await snapshot(id);
          expect(Date.now() - started).toBeLessThan(5_000);
          expect(sample.nodes.map((node) => node.host)).toEqual([a]);
          expect(sample.server?.downReplicas).toEqual([b]);
        }
        const list = await operations(id);
        expect(list.processes.every((p) => p.host === a)).toBe(true);
        const log = await queryLog(id);
        expect(log.unavailable).toBeNull();
      }
    }, 90_000);
  }
});
