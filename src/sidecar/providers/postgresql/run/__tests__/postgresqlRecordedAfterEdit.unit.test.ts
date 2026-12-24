import { afterEach, describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { connections } from '@sidecar/platform/storage/schema';
import {
  createPostgresqlExecutor,
  type PostgresqlRunInput
} from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunCoordinator';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * A same-ID lookup after a profile edit (a new revision, another row cap) answers the stored
 * outcome, not REQUEST_CONFLICT, although the receipt's submitted digest is the execution digest.
 */

async function input(revision: number, resultLimit = 500): Promise<PostgresqlRunInput> {
  const text = 'DELETE FROM t WHERE id = 1';
  const selected = await selectPostgresqlStatement(text, {
    selectionStart: 0,
    selectionEnd: text.length,
    cursorOffset: 0
  });
  if (selected.state !== 'statement') throw new Error('no statement');
  return {
    operationId: 'op-lost-1',
    tabId: 'tab-1',
    profile: {
      id: 'pg-1',
      providerId: 'postgresql',
      name: 'Shop',
      storeResultDocs: 'on',
      writeProtection: false,
      target: {
        connectionId: 'pg-1',
        revision,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 5432,
          database: 'shop',
          username: 'w',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-write'
        },
        password: 'secret',
        sshPassword: undefined
      }
    },
    configRevision: revision,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'public',
      text,
      parameters: []
    },
    origin: 'user',
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: {
      statementClass: selected.classification.statementClass,
      mode: 'cursor',
      command: selected.classification.command,
      statement: selected.statement,
      logOrigin: 'user'
    },
    executionOptions: { resultLimit, timeoutMs: 30_000 },
    publication: 'query-result'
  };
}

const stores: ReturnType<typeof createTestDatabase>[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) {
    s.sqlite.close();
    cleanupTestDatabase(s.path);
  }
});

describe('a lost ID after a profile edit', () => {
  it('answers its receipt, not a conflict', async () => {
    const store = createTestDatabase('review-recorded');
    stores.push(store);
    const now = new Date();
    store.db
      .insert(connections)
      .values({ id: 'pg-1', name: 'pg', uri: 'mongodb://unused', createdAt: now, updatedAt: now })
      .run();
    const receipts = createWriteReceipts(store.db);
    const executor = createPostgresqlExecutor({
      reads: { run: async () => ({}) as never },
      tabResults: { setExecuting: async () => {}, setResult: async () => true },
      writes: {
        run: async (run) => {
          run.receipt.markExecuting();
          run.receipt.markCommitPending();
          run.receipt.settle('committed', { command: 'DELETE', affectedRows: '1' });
          return {
            version: 1,
            providerId: 'postgresql',
            operationId: run.operationId,
            requestDigest: run.requestDigest,
            status: 'success',
            executedAt: now.toISOString(),
            executionTimeMs: 1,
            connectionTimeMs: 1,
            resultLimit: run.resultLimit,
            statementClass: 'dml',
            command: 'DELETE',
            payload: { kind: 'command', command: 'DELETE', affectedRows: '1' },
            affectedRows: '1',
            writeOutcome: 'committed',
            commitAcknowledgedAt: now.toISOString()
          } satisfies SqlResult;
        }
      },
      writeReceipts: receipts,
      currentRevision: () => 4
    });
    const ctx: ProviderRunContext = {
      operationId: 'op-lost-1',
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 30_000,
      startedAt: Date.now(),
      owner: { kind: 'user' },
      committing: () => {}
    };
    await executor.execute(await input(4), ctx);
    // The same caller input, the same revision: the receipt.
    expect(executor.recorded?.(await input(4))).toMatchObject({ status: 'success' });
    // The same caller input after the profile's revision moved (any policy or client edit).
    const afterEdit = executor.recorded?.(await input(5));
    // The same caller input after the default cap changed (no explicit cap from the caller).
    const afterCap = executor.recorded?.(await input(4, 1000));
    expect({ afterEdit, afterCap: afterCap === 'conflict' ? 'conflict' : 'receipt' }).toEqual({
      afterEdit: expect.objectContaining({ status: 'success' }),
      afterCap: 'receipt'
    });
  });
});
