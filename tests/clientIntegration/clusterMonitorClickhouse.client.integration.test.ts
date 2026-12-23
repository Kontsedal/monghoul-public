/**
 * The ClickHouse Cluster Monitor through the real sidecar and the ClickHouse fixture: the tab polls
 * `monitoring.snapshot`, and the ClickHouse adapter turns the sample of the one-node fixture into
 * the header, the health strip and the cards. The Operations view lists the running queries with no
 * request of the monitor, and the query log mode reads the log.
 *
 * The fixture's users have no grant on the system tables the monitor reads, so the case reads as
 * its admin, with a read-only profile: nothing is written.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_CH_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import type { ClusterMonitorApi } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { toModelSamples } from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import type { MonitorCards } from '@renderer/features/clusterMonitor/monitorModel';
import type { ClickhouseSnapshot } from '@shared/providers/monitor/monitorWire';
import { MONITOR_QUERY_ID_PREFIX } from '@sidecar/providers/clickhouse/monitor/clickhouseMonitorSql';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await clickhouseFixtureUp();
const ADMIN = CH_FIXTURE_USERS.admin;

let harness: IntegrationHarness;
let monitor: ClusterMonitorApi;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'clickhouse',
      name: 'Monitor CH',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: chFixtureHost(),
        port: CH_SERVERS.ch268.port,
        database: CH_FIXTURE_DATABASE,
        username: ADMIN.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: ADMIN.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  const tab = await harness.trpc.tab.addClusterMonitor.mutate({
    connectionId: created.id,
    title: 'Monitor: Monitor CH',
    pollIntervalMs: 60_000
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

describe.skipIf(!up)('the ClickHouse Cluster Monitor on the fixture', () => {
  it('polls the snapshot: one node, the header and the health strip', async () => {
    await waitFor(() => monitor.snapshot.peek() !== undefined || monitor.isError.peek(), {
      label: 'monitoring.snapshot'
    });
    expect(monitor.errorMessage.peek()).toBeUndefined();
    const sample = monitor.snapshot.peek() as ClickhouseSnapshot;
    expect(sample.provider).toBe('clickhouse');
    expect(sample.server?.cluster).toBeNull();
    expect(sample.nodes).toHaveLength(1);
    const adapter = monitor.adapter.peek();
    const header = adapter.header(adapter.toModel(sample));
    expect(header.badge).toBeNull();
    expect(header.facts[0]).toBe(`ClickHouse ${CH_SERVERS.ch268.version}`);
    const labels = monitor.healthAlerts.peek().map((alert) => alert.label);
    expect(labels).toEqual(['Memory', 'Connections', 'Max Parts', 'Running Queries']);
    expect(cards().members).toBeNull();
    expect(cards().flow.map((c) => c.key)).toContain('parts');
  });

  it('Operations: the running queries, none of the monitor; the query log reads the log', async () => {
    monitor.setMonitorView('operations');
    await waitFor(() => monitor.slowQueries.peek() !== null, { label: 'operations member' });
    const ops = monitor.slowQueries.peek()!;
    ops.refetchOps();
    await waitFor(() => !ops.opsIsLoading.peek(), { label: 'monitoring.operations' });
    expect(ops.opsIsError.peek()).toBe(false);
    expect(
      ops.filtered.peek().some((op) => String(op.opid).startsWith(MONITOR_QUERY_ID_PREFIX))
    ).toBe(false);
    ops.setViewMode('profiler');
    const log = ops.queryLog!;
    await waitFor(() => log.rows.peek().length > 0 || log.unavailable.peek() !== null, {
      label: 'monitoring.statements'
    });
    expect(log.unavailable.peek()).toBeNull();
    expect(log.rows.peek().some((row) => row.queryId.startsWith(MONITOR_QUERY_ID_PREFIX))).toBe(
      false
    );
    ops.setViewMode('live');
  });
});
