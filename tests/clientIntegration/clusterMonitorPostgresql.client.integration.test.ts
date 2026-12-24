/**
 * The PostgreSQL Cluster Monitor through the real sidecar and the PostgreSQL fixture: the tab finds
 * its engine from the profile summaries, polls `monitoring.snapshot`, and the PostgreSQL adapter
 * turns the sample into the header, the health strip and the cards. The plain `reader` role sees
 * its own sessions only, and the Connections card says so. The picker's list comes from
 * `monitoring.listMonitorDatabases`, and a pick reads that database's tables.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */
import type { ClusterMonitorApi } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { toModelSamples } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { MetricCardSpec, MonitorCards } from '@renderer/features/clusterMonitor/monitorModel';
import { OWN_SESSIONS_NOTICE } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import type { PostgresqlSnapshot } from '@shared/providers/monitor/monitorWire';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let harness: IntegrationHarness;
let connectionId: string;
let monitor: ClusterMonitorApi;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Monitor PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  connectionId = created.id;
  const tab = await harness.trpc.tab.addClusterMonitor.mutate({
    connectionId,
    title: 'Monitor: Monitor PG',
    pollIntervalMs: 60_000 // slow, so a background poll cannot race the cases
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'monitor member' });
  monitor = harness.root.api.tabs.get(tab.id) as ClusterMonitorApi;
  monitor.setActive(true);
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
});

/** The card spec of the sample on screen, as the view builds it. */
function cards(): MonitorCards {
  const adapter = monitor.adapter.peek();
  const snapshot = monitor.snapshot.peek()!;
  return adapter.cards({
    model: adapter.toModel(snapshot),
    samples: toModelSamples(monitor.history.peek(), adapter.toModel),
    sparkTs: monitor.sparkTs.peek(),
    rateSparkTs: monitor.rateSparkTs.peek(),
    rates: monitor.rates.peek(),
    context: monitor.cardContext.peek()
  });
}

const card = (key: string): MetricCardSpec => cards().flow.find((c) => c.key === key)!;

describe.skipIf(!up)('the PostgreSQL Cluster Monitor against the fixture', () => {
  it('polls the snapshot and shows the PostgreSQL header and health strip', async () => {
    await waitFor(() => monitor.snapshot.peek() !== undefined, { label: 'monitoring.snapshot' });
    expect(monitor.adapter.peek().providerId).toBe('postgresql');
    expect(monitor.isError.peek()).toBe(false);
    expect(monitor.data.peek()).toBeUndefined();
    const adapter = monitor.adapter.peek();
    const header = adapter.header(adapter.toModel(monitor.snapshot.peek()!));
    expect(header.badge).toBe('Primary');
    expect(header.facts[0]).toMatch(/^PostgreSQL 18\./);
    expect(header.facts).toContain(`Database: ${FIXTURE_DATABASE}`);
    expect(header.sampleMs).toBeGreaterThanOrEqual(0);
    const labels = monitor.healthAlerts.peek().map((alert) => alert.label);
    // The plain `reader` role sees its own sessions only, and the chips say so.
    expect(labels).toEqual([
      'Cache Hit',
      'Connections',
      'Blocked (own sessions)',
      'Idle in Transaction (own sessions)'
    ]);
  });

  it('a plain role sees its own sessions only, and the card says so', () => {
    const connections = card('connections');
    expect(connections.items.map((item) => item.key)).toContain('connections-own-unavailable');
    // The cards of every database still draw.
    expect(card('transactions').items[0]).toMatchObject({ key: 'commits', emphasis: true });
  });

  it('pg_stat_statements is missing on the fixture: the card shows the steps', async () => {
    await waitFor(
      () => monitor.snapshot.peek()?.unavailable.some((u) => u.section === 'statements') ?? false,
      { label: 'the statements probe' }
    );
    const statements = card('statements');
    expect(statements.items[0]).toMatchObject({ kind: 'notice', title: 'Not enabled' });
    expect((statements.items[0] as { hint: string }).hint).toContain('shared_preload_libraries');
  });

  it('the picker lists the databases, and a pick reads that database', async () => {
    await waitFor(() => monitor.cardContext.peek().databases.length > 0, {
      label: 'monitoring.listMonitorDatabases'
    });
    expect(monitor.cardContext.peek().databases).toContain(FIXTURE_DATABASE);
    expect(card('tables').items[0]).toMatchObject({
      kind: 'picker',
      value: FIXTURE_DATABASE
    });
    monitor.pickDatabase('postgres');
    await waitFor(
      () =>
        (monitor.snapshot.peek() as PostgresqlSnapshot | undefined)?.tables?.database ===
        'postgres',
      {
        label: 'the tables of postgres'
      }
    );
    expect(card('tables').items[0]).toMatchObject({ kind: 'picker', value: 'postgres' });
  });

  it('Operations: the Live list of the role, idle in a transaction, and the own-sessions notice', async () => {
    // A session of the same role, idle in a transaction: the role sees it.
    const idle = new pg.Client(fixtureConfig('pg18', 'reader'));
    await idle.connect();
    try {
      await idle.query('BEGIN');
      await idle.query('SELECT 1 AS mon05_idle');
      const pid = Number((await idle.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      monitor.setMonitorView('operations');
      await waitFor(() => monitor.slowQueries.peek() !== null, { label: 'operations member' });
      const ops = monitor.slowQueries.peek()!;
      ops.refetchOps();
      await waitFor(() => ops.filtered.peek().some((op) => op.opid === pid), {
        label: 'the idle session in the Live list'
      });
      const row = ops.filtered.peek().find((op) => op.opid === pid)!;
      expect(row.type).toBe('idle in transaction');
      expect(row.namespace).toBe(FIXTURE_DATABASE);
      expect(row.commandShape).toBe('SELECT pg_backend_pid() AS pid');
      expect(ops.opsNotice.peek()).toBe(OWN_SESSIONS_NOTICE);
      // The monitor's own reads are not rows.
      expect(ops.filtered.peek().some((op) => op.appName === 'Monghoul Monitor')).toBe(false);
      // The read-only profile refuses Terminate, after the destructive confirm, in plain
      // words, and the session lives on.
      harness.fakes.confirm.answer = true;
      harness.fakes.toasts.length = 0;
      ops.handleTerminate(pid);
      await waitFor(() => harness.fakes.toasts.length > 0, { label: 'the Terminate answer' });
      expect(harness.fakes.confirm.asked.at(-1)?.title).toBe('Terminate Session');
      expect(harness.fakes.toasts.at(-1)).toMatchObject({
        level: 'error',
        message: 'Failed to terminate the session',
        detail:
          'This connection is read-only. Cancel and Terminate need a connection that may write.'
      });
      expect((await idle.query('SELECT 1 AS one')).rows[0].one).toBe(1);
      // The switch hides the sessions idle in a transaction.
      ops.toggleExcludeInternal();
      await waitFor(() => !ops.filtered.peek().some((op) => op.opid === pid), {
        label: 'the idle session hidden'
      });
    } finally {
      await idle.query('ROLLBACK').catch(() => {});
      await idle.end();
    }
  });

  it('Statements: the fixture has no pg_stat_statements, so the mode shows the steps', async () => {
    monitor.setMonitorView('operations');
    await waitFor(() => monitor.slowQueries.peek() !== null, { label: 'operations member' });
    const ops = monitor.slowQueries.peek()!;
    ops.setViewMode('profiler');
    const statements = ops.statements!;
    await waitFor(() => statements.unavailable.peek() !== null, { label: 'monitoring.statements' });
    expect(statements.unavailable.peek()).toMatchObject({
      section: 'statements',
      reason: 'missing'
    });
    expect(statements.unavailable.peek()?.hint).toContain('CREATE EXTENSION pg_stat_statements');
    expect(statements.rows.peek()).toEqual([]);
    ops.setViewMode('live');
  });
});
