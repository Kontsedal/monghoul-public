/**
 * The connection modal's Test writes one `connection.test` row that the log routes show: a real
 * sidecar, the real modal, the real `mongodb-plain`, and a port with no server for a real failure.
 * The row names the stage and holds no host or port.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openConnectionForm,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI } from '@tests/clientIntegration/mongo';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

type ConnectionModalApi = CtrlApi<typeof connectionModalController>;

let harness: IntegrationHarness;

const open = async (): Promise<ConnectionModalApi> =>
  await openConnectionForm<ConnectionModalApi, 'add-connection'>(harness, 'add-connection', {
    mode: 'add'
  });

/** The `connection` rows the log routes answer for the test of `label`. */
async function testRows(label: string) {
  const page = await harness.trpc.operationLogs.listActivities.query({
    filter: { categories: ['connection'], mode: 'all' },
    pageSize: 200
  });
  return page.rows.filter((row) => row.targetSnapshot.label === label);
}

beforeAll(async () => {
  await installModalCatalog();
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 90_000);

afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal disposed' });
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

describe('Test Connection writes its log row', () => {
  it('a good Test is one success row of the unsaved test, from the connection form', async () => {
    const modal = await open();
    modal.name.set('log-row-good');
    modal.uri.set(MONGO_URI);

    await modal.handleTestConnection();
    expect(modal.testStatus.value).toBe('success');

    const rows = await testRows('log-row-good');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      providerId: 'mongodb',
      category: 'connection',
      action: 'test',
      state: 'success',
      origin: 'user',
      source: 'connection-form',
      connectionId: null,
      targetSnapshot: { kind: 'unsaved-test', providerId: 'mongodb' }
    });
    const steps = await harness.trpc.operationLogs.listActivitySteps.query({
      operationId: rows[0]?.operationId ?? ''
    });
    expect(steps.map((step) => [step.phase, step.outcome])).toEqual([['connect', 'success']]);
  });

  it('a failed Test is one error row with a stage word, and no host or port', async () => {
    const modal = await open();
    modal.name.set('log-row-bad');
    modal.connectionMode.set('form');
    modal.host.set('127.0.0.1');
    modal.port.set(27999);
    modal.timeoutMs.set(2000);

    await modal.handleTestConnection();
    await waitFor(() => modal.testStatus.value === 'error', { label: 'test failure' });

    const [row] = await testRows('log-row-bad');
    expect(row).toMatchObject({ action: 'test', state: 'error' });
    expect(row?.error?.phase).toBeTruthy();
    const detail = await harness.trpc.operationLogs.getActivity.query({ logId: row?.logId ?? '' });
    expect(JSON.stringify(detail)).not.toContain('127.0.0.1');
    expect(JSON.stringify(detail)).not.toContain('27999');
  });
});
