/**
 * The Logs modal against a real sidecar, for the connection rows: a failed connection test writes a
 * `connection.test` row, the Failed connections view lists and counts it with its stage, the change
 * event reaches an open window without the 30 s poll, and the steps of the row come through the
 * real route.
 *
 * It needs no container. The profile points at a closed port on this machine, so every test of it
 * fails at once.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import { failedWhile } from '@renderer/features/modals/system/logsModal/logsModal.words';
import type { ActivityRow } from '@shared/activity';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type LogsModalApi = CtrlApi<typeof logsModalController>;

let harness: IntegrationHarness;
let connectionId: string;
let tests = 0;

/** A PostgreSQL profile at a port that nothing listens on. */
const CLOSED_PROFILE = {
  providerId: 'postgresql' as const,
  name: 'Closed PG',
  color: null,
  storeResultDocs: null,
  writeProtection: null,
  savePassword: true,
  config: {
    version: 1 as const,
    host: '127.0.0.1',
    port: 1,
    database: 'postgres',
    username: 'nobody',
    tls: { mode: 'disable' as const },
    connectTimeoutMs: 2000,
    queryTimeoutMs: 5000,
    resultCap: 100,
    accessMode: 'read-only' as const
  },
  secrets: {
    password: { action: 'set' as const, value: 'not-a-secret-here', persist: true },
    sshPassword: { action: 'keep' as const }
  }
};

/** One saved test of the closed profile: it fails, and the log owner writes its row. */
async function failedTest(): Promise<void> {
  tests += 1;
  await harness.trpc.providerProfiles.test
    .mutate({
      operationId: `rl07-test-${tests}`,
      profile: CLOSED_PROFILE,
      saved: { connectionId }
    })
    .catch(() => undefined);
}

function rows(modal: LogsModalApi): ActivityRow[] {
  return modal.logs.data.peek()?.rows ?? [];
}

function closeModal(): Promise<void> {
  harness.fakes.deps.modals?.close('logs');
  return waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closed' });
}

beforeAll(async () => {
  await installModalCatalog();
  harness = await createIntegrationHarness({ isolate: true });
  const created = await harness.trpc.providerProfiles.create.mutate({ profile: CLOSED_PROFILE });
  connectionId = created.id;
  await failedTest();
}, 120_000);

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
});

describe('Logs modal — connection rows against a real sidecar', () => {
  it('lists and counts a failed test in Failed connections, with its stage word', async () => {
    const modal = await openModal<LogsModalApi, 'logs'>(harness, 'logs', {
      initialFilter: { viewId: 'failed-connections' }
    });
    await waitFor(() => rows(modal).length > 0, { label: 'the failed test row' });
    const row = rows(modal)[0]!;
    expect(`${row.category}.${row.action}`).toBe('connection.test');
    expect(row.state).toBe('error');
    expect(row.connectionId).toBe(connectionId);
    // The stage comes from the error's own code. A closed port fails before any sign-in.
    expect(failedWhile(row.error)).toMatch(/^Failed/);
    expect(row.error?.message).not.toContain('not-a-secret-here');
    await waitFor(() => (modal.failedCount.peek() ?? 0) > 0, {
      label: 'the failed count of the list'
    });
    await waitFor(() => modal.counts.data.peek() !== undefined, { label: 'the counts' });
    expect(modal.counts.data.peek()?.categories['connection'] ?? 0).toBeGreaterThan(0);
    await closeModal();
  });

  it('reads the steps of the selected connection row through the real route', async () => {
    const modal = await openModal<LogsModalApi, 'logs'>(harness, 'logs', {
      initialFilter: { viewId: 'connections', connectionId }
    });
    await waitFor(() => rows(modal).length > 0, { label: 'the connection rows' });
    await waitFor(() => modal.selectedLogId.peek() !== null, { label: 'the auto-selected row' });
    await waitFor(() => modal.timeline.peek() !== null || modal.stepsFailed.peek(), {
      label: 'the steps read'
    });
    expect(modal.stepsFailed.peek()).toBe(false);
    await closeModal();
  });

  it('shows a new row in an open window through the change event, not the 30 s poll', async () => {
    const modal = await openModal<LogsModalApi, 'logs'>(harness, 'logs', {
      initialFilter: { viewId: 'connections' }
    });
    await waitFor(() => rows(modal).length > 0, { label: 'the first rows' });
    const before = rows(modal).length;
    await failedTest();
    // The poll is 30 s; the wait gives up long before it, so only the event can pass this.
    await waitFor(() => rows(modal).length > before, {
      label: 'the row the event announced',
      timeoutMs: 8000
    });
    await closeModal();
  });

  it('applies the preset once: a window that comes back keeps the user`s view', async () => {
    const modal = await openModal<LogsModalApi, 'logs'>(harness, 'logs', {
      initialFilter: { viewId: 'failed-connections' }
    });
    modal.handleOperationTypeChange('all');
    modal.handleStatusChange('all');
    // No Type and no Status: the minor rows hide, so the filters amount to the work.
    expect(modal.viewId.peek()).toBe('work');
    await closeModal();
    // A fresh open is a new stack entry: the preset applies again.
    const again = await openModal<LogsModalApi, 'logs'>(harness, 'logs', {
      initialFilter: { viewId: 'failed-connections' }
    });
    expect(again.viewId.peek()).toBe('failed-connections');
    await closeModal();
  });
});
