/**
 * A cover during a long-task modal's enqueue. The cover disposes the modal's controller, and the
 * job runs on in the operations footer. The modal says nothing: no "failed" toast for a job that
 * runs. The start mutation is detached, so the dispose does not abort the request; the fake
 * still rejects on an abort, so a cancelled request would show here.
 */
import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import { importCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@renderer/workspace/modals/controllerRegistry', () => ({
  modalController: (id: string) =>
    id === 'generate'
      ? generateDataController
      : id === 'import'
        ? importCollectionController
        : undefined
}));

import { applyOperationEvent, resetOperationsFeed } from '@renderer/data/operationsFeed';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { currentOperations } from '@renderer/features/footer/components/currentOperations/currentOperations.controller';
import { modalChild } from '@renderer/workspace/modals/modalChild';
import { __resetModalStackForTest, publishTopModal } from '@renderer/workspace/modals/modalStack';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';

const hostController = defineController((ctx) => ({
  modal: modalChild(ctx),
  footer: currentOperations(ctx)
}));
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
afterEach(() => {
  __resetModalStackForTest();
  resetOperationsFeed();
});

function makeDeps() {
  const now = Date.parse('2026-10-14T00:00:02Z');
  const calls: any[] = [];
  const jobs: any[] = [];
  // The server registers the job and answers after a while; the client's abort link rejects at
  // once with an AbortError when the signal aborts. The server already started the job.
  const enqueue = (kind: string) => (input: any, opts?: { signal?: AbortSignal }) => {
    calls.push(input);
    const operation = {
      id: input.operationId,
      kind,
      status: 'running',
      progress: 10,
      title: kind,
      progressDescription: 'Running',
      createdAt: new Date(now - 1000).toISOString(),
      connectionId: 'c',
      cancellable: true
    };
    jobs.push(operation);
    applyOperationEvent({ type: 'operation:started', payload: { operation } } as any, now);
    return new Promise((_res, rej) => {
      opts?.signal?.addEventListener('abort', () =>
        rej(new DOMException('The operation was aborted.', 'AbortError'))
      );
    });
  };
  const deps: any = {
    trpc: {
      providerProfiles: fakeProfileRoutes(() => []),
      connectionTree: { getDbSchemas: { query: () => new Promise(() => {}) } },
      generate: {
        generatePreviewV2: { mutate: async () => ({ documents: [] }) },
        generateDataV2: { mutate: enqueue('generate') }
      },
      import: {
        importFromJSON: { mutate: enqueue('import') },
        importFromCSV: { mutate: enqueue('import') },
        importFromExcel: { mutate: enqueue('import') }
      },
      operations: {
        listOperations: { query: async () => jobs },
        cancelTask: { mutate: vi.fn(async () => ({})) }
      }
    },
    dialog: { openFileGrant: async () => ({ path: '/tmp/people.json', grant: 'g1' }) },
    confirm: { ask: vi.fn(async () => true) },
    toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    modals: { close: vi.fn() },
    now: () => now
  };
  return { deps, calls };
}

it('generate: a cover during the enqueue says no failure for the job that runs on', async () => {
  const { deps, calls } = makeDeps();
  const host = createTestController(hostController, { props: undefined as never, deps });
  const entry: any = {
    id: 'generate',
    props: { connectionId: 'c', dbName: 'db', collectionName: 'items' }
  };
  try {
    publishTopModal(entry);
    await settle();
    dbSchemasQuery.setData(
      'c',
      'db',
      () =>
        [
          {
            collectionName: 'items',
            schema: { fields: [{ name: 'name', types: ['string'], count: 1 }] }
          }
        ] as never
    );
    const first: any = host.api.modal.api.value;
    void first.handleGenerate();
    await settle();
    expect(calls).toHaveLength(1);
    publishTopModal({ id: 'cover', props: {} } as any);
    await settle();
    publishTopModal(entry);
    await settle();
    expect(calls).toHaveLength(1);
    expect(deps.toast.error).not.toHaveBeenCalled();
  } finally {
    host.dispose();
  }
});

it('import collection: a cover during the enqueue says no failure for the job that runs on', async () => {
  const { deps, calls } = makeDeps();
  const host = createTestController(hostController, { props: undefined as never, deps });
  const entry: any = { id: 'import', props: { connectionId: 'c', dbName: 'db' } };
  try {
    publishTopModal(entry);
    await settle();
    const first: any = host.api.modal.api.value;
    await first.browseFile();
    void first.handleImport();
    await settle();
    expect(calls).toHaveLength(1);
    publishTopModal({ id: 'cover', props: {} } as any);
    await settle();
    expect(calls).toHaveLength(1);
    expect(deps.toast.error).not.toHaveBeenCalled();
  } finally {
    host.dispose();
  }
});
