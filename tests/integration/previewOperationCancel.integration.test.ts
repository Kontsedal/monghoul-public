import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { createProviderRuntime, type ProviderRuntime } from '@sidecar/providers/providerRuntime';
import { createPreviewProcedures } from '@sidecar/query/previewProcedures';
import { createCallerFactory, router } from '@sidecar/trpc';

/**
 * Cancelling a preview / explain from the operations panel.
 *
 * The route registers the run through the outer operation, and the feature reads its signal. The id
 * arrives on the `operation:started` event, as the footer learns it, and `stop()` on that id must
 * abort the run rather than leave it hanging.
 *
 * No container needed: RFC 5737 TEST-NET-1 routes nowhere, so the connect the preview is waiting
 * on sits in server selection until the abort lands. The 30s `timeout` keeps the driver's own
 * deadline far away — a case that takes 30 seconds is a case where the cancel did nothing.
 */
const BLACKHOLE: ConnectionData = {
  id: 'preview-blackhole',
  name: 'Blackhole',
  uri: 'mongodb://192.0.2.1:27017',
  timeout: 30000
};

describe('cancelling a preview', () => {
  let model: OperationsModel;
  let caller: {
    executePreview: (
      input: Record<string, unknown>
    ) => Promise<{ success: boolean; error?: string }>;
  };
  let runtime: ProviderRuntime;
  let events: any[];
  let unsub: () => void;

  const startedId = (kind: string): string | undefined =>
    events.find((e) => e.type === 'operation:started' && e.payload.operation.kind === kind)?.payload
      .operation.id;

  beforeEach(() => {
    model = new OperationsModel();
    // The preview procedures take the runtime's features, and the features its pool.
    runtime = createProviderRuntime(
      {
        providerProfilesModel: {} as never,
        connectionsModel: {} as never,
        catalogModel: {} as never,
        workspaceModel: { bindReviews: () => {}, bindResults: () => {} } as never,
        operationsModel: model,
        operationLogsModel: {} as never,
        sidebarTreeModel: {} as never,
        uiStateModel: {} as never,
        postgresqlCatalogCache: {} as never,
        postgresqlPins: {} as never,
        clickhouseCatalogCache: {} as never,
        clickhousePins: {} as never,
        sqliteCatalogCache: {} as never,
        sqlitePins: {} as never,
        redisPins: {} as never,
        redisCatalogCache: {} as never,
        writeReceipts: {} as never
      },
      {}
    );
    const procedures = createPreviewProcedures({
      features: runtime.features,
      providerOf: async () => 'mongodb',
      connectionService: { getById: async () => BLACKHOLE },
      operationsModel: model,
      operationLogsModel: {} as never,
      approvalBroker: { findByTabId: () => undefined }
    });
    caller = createCallerFactory(router(procedures))({}) as never;
    events = [];
    unsub = subscribe((e) => events.push(e));
  });

  afterEach(async () => {
    unsub();
    // The shared connect attempt outlives the detached preview by design — kill it, then drop the
    // pool so the next test (and the runner) is not left with a client retrying into the void.
    model.stop(`connect:${BLACKHOLE.id}`);
    await runtime.dispose();
  });

  it('registers the run and aborts it when the row is cancelled', async () => {
    const run = caller.executePreview({
      connectionId: BLACKHOLE.id,
      dbName: 'shop',
      code: "db.collection('orders').find({})"
    });
    await Bun.sleep(5);

    const operationId = startedId('preview');
    expect(operationId).toBeDefined();
    expect(model.getAll().find((op) => op.id === operationId)).toMatchObject({
      kind: 'preview',
      status: 'running',
      title: 'Preview on shop',
      connectionId: BLACKHOLE.id,
      progress: null,
      cancellable: true
    });

    expect(model.stop(operationId!)).toBe(true);

    // A preview returns its failure rather than throwing it.
    const result = await run;
    expect(result.success).toBe(false);
    expect(result.error).toBe('Operation cancelled');

    // `stop()` already wrote the verdict; the failure path must not overwrite it with `failed`.
    expect(model.getAll().find((op) => op.id === operationId)).toMatchObject({
      status: 'cancelled',
      progressDescription: 'Cancelled by user'
    });
    // Quiet: the caller is handed the error, so the registry says nothing on top of it.
    expect(events.filter((e) => e.type === 'toast:show')).toEqual([]);
  });

  it('registers an explain under its own kind', async () => {
    const run = caller.executePreview({
      connectionId: BLACKHOLE.id,
      dbName: 'shop',
      code: "db.collection('orders').find({})",
      explain: true
    });
    await Bun.sleep(5);

    const operationId = startedId('explain');
    expect(operationId).toBeDefined();
    expect(model.getAll().find((op) => op.id === operationId)).toMatchObject({
      kind: 'explain',
      title: 'Explain on shop'
    });

    model.stop(operationId!);
    expect((await run).success).toBe(false);
  });
});
