import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import { AdhocRunFailed } from '@sidecar/providers/mongodb/script/previewFeature';
import { LOGGED_REQUEST_TEXT_BYTES, loggedRequestText } from '@sidecar/query/loggedRequestText';
import {
  confirmsWrite,
  createPreviewProcedures,
  UNDER_REVIEW_TEXT
} from '@sidecar/query/previewProcedures';
import { createCallerFactory, router } from '@sidecar/trpc';
import { recordingOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';

/** The preview entries' pure parts. */

const connection = {
  id: 'p1',
  name: 'p1',
  uri: 'mongodb://h',
  databases: [],
  configRevision: 4
} as ConnectionData;

describe('confirmsWrite', () => {
  const digest = (over: Partial<{ revision: number; database: string; code: string }> = {}) =>
    writeConfirmationDigest({
      connectionId: 'p1',
      configRevision: over.revision ?? 4,
      database: over.database ?? 'db',
      code: over.code ?? 'db.c.drop()'
    });

  it('holds only for the digest of this code, database and revision', async () => {
    expect(await confirmsWrite({ digest: await digest() }, connection, 'db', 'db.c.drop()')).toBe(
      true
    );
    expect(await confirmsWrite(undefined, connection, 'db', 'db.c.drop()')).toBe(false);
    expect(
      await confirmsWrite(
        { digest: await digest({ code: 'db.d.drop()' }) },
        connection,
        'db',
        'db.c.drop()'
      )
    ).toBe(false);
    expect(
      await confirmsWrite(
        { digest: await digest({ database: 'x' }) },
        connection,
        'db',
        'db.c.drop()'
      )
    ).toBe(false);
    expect(
      await confirmsWrite(
        { digest: await digest({ revision: 3 }) },
        connection,
        'db',
        'db.c.drop()'
      )
    ).toBe(false);
  });
});

describe('a preview of a tab under review', () => {
  /** A preview caller whose broker holds `status` for tab `t1`, and what reached the feature. */
  const callerWith = (status: string | undefined) => {
    const evaluated: string[] = [];
    const resolved: string[] = [];
    const preview = async (_connection: unknown, request: { code: string }) => {
      evaluated.push(request.code);
      return { answer: { success: true, result: [] }, operations: [], written: [] };
    };
    const caller = createCallerFactory(
      router(
        createPreviewProcedures({
          features: { preview: { preview } } as never,
          providerOf: async (id) => {
            resolved.push(id);
            return 'mongodb';
          },
          connectionService: { getById: async () => connection } as never,
          operationsModel: new OperationsModel(),
          operationLogsModel: {} as never,
          approvalBroker: {
            findByTabId: (tabId) => (tabId === 't1' && status ? ({ status } as never) : undefined)
          }
        })
      )
    )({});
    return { caller, evaluated, resolved };
  };
  const code = "(await db.events.insertOne({ marker: 'r9' }), db.events.find())";

  it('refuses Explain before it resolves the connection or evaluates any code', async () => {
    const { caller, evaluated, resolved } = callerWith('pending');
    const run = caller.executePreview({
      connectionId: 'p1',
      dbName: 'db',
      code,
      explain: true,
      explainVerbosity: 'executionStats',
      tabId: 't1'
    });
    expect(await rejection(run)).toMatchObject({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
    expect(evaluated).toEqual([]);
    expect(resolved).toEqual([]);
  });

  it('runs for a decided review, another tab and a caller outside a tab', async () => {
    for (const [status, tabId] of [
      ['approved', 't1'],
      ['pending', 't2'],
      ['pending', undefined]
    ] as const) {
      const { caller, evaluated } = callerWith(status);
      const answer = await caller.executePreview({
        connectionId: 'p1',
        dbName: 'db',
        code,
        explain: true,
        ...(tabId ? { tabId } : {})
      });
      expect(answer).toMatchObject({ success: true });
      expect(evaluated).toEqual([code]);
    }
  });
});

describe('the log row of a grid write', () => {
  it('a write the server finished before a stop landed ends success, as a mutation', async () => {
    const operationsModel = new OperationsModel();
    const { owner, logs } = recordingOwner();
    const code = 'db.orders.deleteOne({ a: 1 })';
    const generated = {
      // The server finishes the write, and the stop lands while the answer is on its way.
      generated: async (_connection: unknown, _request: unknown, context: FeatureContext) => {
        await new Promise<void>((resolve) => {
          context.signal.addEventListener('abort', () => resolve());
        });
        return {
          answer: { success: true, collectionName: 'orders' },
          operations: ['deleteOne'],
          written: [{ dbName: 'db', collectionName: 'orders' }]
        };
      }
    };
    const caller = createCallerFactory(
      router(
        createPreviewProcedures({
          features: { generated } as never,
          providerOf: async () => 'mongodb',
          connectionService: { getById: async () => connection } as never,
          operationsModel,
          operationLogsModel: { owner } as never,
          approvalBroker: { findByTabId: () => undefined }
        })
      )
    )({});
    const answer = caller.executeGenerated({ connectionId: 'p1', dbName: 'db', code });
    for (let wait = 0; operationsModel.getAll().length === 0 && wait < 100; wait++) {
      await Bun.sleep(5);
    }
    operationsModel.stop(operationsModel.getAll()[0]!.id);

    expect(await answer).toMatchObject({ success: true });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      category: 'mutation',
      action: 'apply',
      origin: 'user',
      source: 'grid',
      request: { providerId: 'mongodb', database: 'db', text: code }
    });
    expect(logs[0]?.end).toMatchObject({
      state: 'success',
      target: { native: { database: 'db', collection: 'orders' } }
    });
    expect(logs[0]?.end?.error).toBeUndefined();
  });
});

const NEWLINE = String.fromCharCode(10);

describe('the log row of a long generated write (a staged MongoDB apply)', () => {
  /** A generated-write caller whose feature finishes, and the operations and log rows it made. */
  const callerFor = () => {
    const operationsModel = new OperationsModel();
    const { owner, logs } = recordingOwner();
    const seen: string[] = [];
    const generated = {
      generated: async (_connection: unknown, request: { code: string }) => {
        seen.push(request.code);
        return {
          answer: { success: true, result: { done: [1] } },
          operations: ['updateOne'],
          written: [{ dbName: 'db', collectionName: 'orders' }]
        };
      }
    };
    const caller = createCallerFactory(
      router(
        createPreviewProcedures({
          features: { generated } as never,
          providerOf: async () => 'mongodb',
          connectionService: { getById: async () => connection } as never,
          operationsModel,
          operationLogsModel: { owner } as never,
          approvalBroker: { findByTabId: () => undefined }
        })
      )
    )({});
    return { caller, logs, seen, operationsModel };
  };

  it('the row keeps the first 64 KiB and says how long the code was; the run takes it whole', async () => {
    const { caller, logs, seen } = callerFor();
    const code = `db.orders.updateOne({ _id: 1 }, { $set: { v: "${'é'.repeat(80_000)}" } })`;
    expect(await caller.executeGenerated({ connectionId: 'p1', dbName: 'db', code })).toMatchObject(
      { success: true }
    );
    expect(seen).toEqual([code]);
    const text = (logs[0]?.request as { text: string } | undefined)?.text ?? '';
    const bytes = Buffer.byteLength(code, 'utf8');
    const tail = `${NEWLINE}... (cut, ${bytes} bytes in all)`;
    expect(text.endsWith(tail)).toBe(true);
    const head = text.slice(0, text.length - tail.length);
    expect(Buffer.byteLength(head, 'utf8')).toBeLessThanOrEqual(LOGGED_REQUEST_TEXT_BYTES);
    expect(Buffer.byteLength(head, 'utf8')).toBeGreaterThan(LOGGED_REQUEST_TEXT_BYTES - 4);
    expect(code.startsWith(head)).toBe(true);
  });

  it('a short code is kept whole', () => {
    expect(loggedRequestText('db.c.deleteOne({ _id: 1 })')).toBe('db.c.deleteOne({ _id: 1 })');
    expect(loggedRequestText('abcdef', 4)).toBe(`abcd${NEWLINE}... (cut, 6 bytes in all)`);
  });

  it('the window names the operation, so a Stop reaches it', async () => {
    const { caller, operationsModel } = callerFor();
    const ids: string[] = [];
    const register = operationsModel.register.bind(operationsModel);
    operationsModel.register = ((id: string, ...rest: unknown[]) => {
      ids.push(id);
      return (register as (...args: unknown[]) => unknown)(id, ...rest);
    }) as never;
    await caller.executeGenerated({
      connectionId: 'p1',
      dbName: 'db',
      code: 'db.c.deleteOne({ _id: 1 })',
      operationId: 'apply-1'
    });
    expect(ids).toEqual(['apply-1']);
  });
});

describe('the log row of a preview that writes', () => {
  /** A preview caller whose feature answers `answer`, and the log rows its owner recorded. */
  const callerWith = (
    answer: Record<string, unknown>,
    written: { dbName: string; collectionName: string }[]
  ) => {
    const { owner, logs } = recordingOwner();
    const preview = async () => ({ answer, operations: ['aggregate'], written });
    const caller = createCallerFactory(
      router(
        createPreviewProcedures({
          features: { preview: { preview } } as never,
          providerOf: async () => 'mongodb',
          connectionService: { getById: async () => connection } as never,
          operationsModel: new OperationsModel(),
          operationLogsModel: { owner } as never,
          approvalBroker: { findByTabId: () => undefined }
        })
      )
    )({});
    return { caller, logs };
  };

  it('a $out or $merge preview keeps one query row with its code and the written collection', async () => {
    for (const stage of ['$out', '$merge']) {
      const code = `db.getCollection('orders').aggregate([{ "${stage}": "archive" }])`;
      const { caller, logs } = callerWith({ success: true, result: [] }, [
        { dbName: 'db', collectionName: 'archive' }
      ]);
      expect(await caller.executePreview({ connectionId: 'p1', dbName: 'db', code })).toMatchObject(
        {
          success: true
        }
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        category: 'query',
        action: 'execute',
        origin: 'user',
        source: 'editor',
        connectionId: 'p1',
        request: { providerId: 'mongodb', kind: 'javascript', database: 'db', text: code }
      });
      expect(logs[0]?.end).toMatchObject({
        state: 'success',
        target: { native: { database: 'db', collection: 'archive' } }
      });
    }
  });

  it('a failed write preview ends its row as an error with the message', async () => {
    const code = `db.getCollection('orders').aggregate([{ "$out": "archive" }])`;
    const { owner, logs } = recordingOwner();
    const preview = async () => {
      throw new AdhocRunFailed({
        answer: { success: false, error: 'Write protection blocked: $out' },
        operations: [],
        written: []
      });
    };
    const caller = createCallerFactory(
      router(
        createPreviewProcedures({
          features: { preview: { preview } } as never,
          providerOf: async () => 'mongodb',
          connectionService: { getById: async () => connection } as never,
          operationsModel: new OperationsModel(),
          operationLogsModel: { owner } as never,
          approvalBroker: { findByTabId: () => undefined }
        })
      )
    )({});
    expect(await caller.executePreview({ connectionId: 'p1', dbName: 'db', code })).toMatchObject({
      success: false,
      error: 'Write protection blocked: $out'
    });
    expect(logs[0]?.end).toMatchObject({
      state: 'error',
      error: { code: 'OPERATION_FAILED', message: 'Write protection blocked: $out' }
    });
  });

  it('a read preview and a read Explain keep no row', async () => {
    const { caller, logs } = callerWith({ success: true, result: [] }, []);
    await caller.executePreview({
      connectionId: 'p1',
      dbName: 'db',
      code: "db.getCollection('orders').aggregate([{ $match: { a: 1 } }, { $limit: 20 }])"
    });
    await caller.executePreview({
      connectionId: 'p1',
      dbName: 'db',
      code: 'db.orders.find({ a: 1 })',
      explain: true
    });
    expect(logs).toEqual([]);
  });
});
