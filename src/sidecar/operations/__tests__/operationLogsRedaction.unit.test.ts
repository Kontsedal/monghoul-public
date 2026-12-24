import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The stored request and command of an operation log must not hold a credential.
 *
 * `shared/query/queryRedaction.ts` has the unit tests for the pattern itself. These assert the WIRING:
 * that the log owner applies it to a request and to an administration command, that the redacted
 * text is what reaches SQLite, and that an ordinary query is stored byte for byte. The owner is the
 * one writer, so a regression here puts clear-text passwords back on disk for the query path, the
 * index procedures and the collection admin at once.
 */

const { db, sqlite, path } = createTestDatabase('operation-logs-redaction');
const repository = new OperationLogsRepository(db);
const model = new OperationLogsModel(repository, new UIStateModel(new UIStateRepository(db)));

let next = 0;

/** One ended row with `text` as its MongoDB request, or as an administration command. */
async function logCode(text?: string, as: 'request' | 'command' = 'request') {
  next += 1;
  const operationId = `op-${next}`;
  const { logId } = model.owner.begin({
    operationId,
    providerId: 'mongodb',
    ...(as === 'request'
      ? { category: 'query', action: 'execute' }
      : { category: 'administration', action: 'users' }),
    origin: 'user',
    source: 'editor',
    connectionId: null,
    target: { kind: 'app', version: 1 },
    ...(text === undefined
      ? {}
      : as === 'request'
        ? {
            request: {
              version: 1,
              providerId: 'mongodb',
              kind: 'javascript',
              database: 'db',
              text
            }
          }
        : { command: text }),
    state: 'running'
  });
  await model.owner.finish(operationId, { state: 'success', durationMs: 1 });
  return logId;
}

/**
 * Reads the stored request and the metadata straight out of SQLite, past the model that wrote
 * them. An administration command lives in the metadata. A row with none has `null` for both.
 */
function storedRequestText(id: string): string | null {
  const row = sqlite
    .query('SELECT provider_request, activity_metadata FROM operation_logs WHERE id = ?')
    .get(id) as { provider_request: string | null; activity_metadata: string | null } | undefined;
  const request = row?.provider_request ? (JSON.parse(row.provider_request).text as string) : null;
  const command = row?.activity_metadata
    ? ((JSON.parse(row.activity_metadata).command as string | undefined) ?? null)
    : null;
  return request ?? command;
}

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('operation log request text', () => {
  it('never stores the password from a createUser', async () => {
    const id = await logCode(
      "db.createUser({ user: 'svc', pwd: 'hunter2', roles: ['readWrite'] })"
    );

    const stored = storedRequestText(id);
    expect(stored).not.toContain('hunter2');
    expect(stored).toContain('[redacted]');
    // The row still answers what ran, which is the point of redacting rather than dropping it.
    expect(stored).toContain('db.createUser');
    expect(stored).toContain("user: 'svc'");
  });

  it('never stores the password from a pasted connection URI', async () => {
    const id = await logCode("connect('mongodb+srv://appuser:s3cret@cluster.example.net')");

    expect(storedRequestText(id)).not.toContain('s3cret');
    expect(storedRequestText(id)).toContain('appuser');
  });

  it('never stores a password in an administration command either', async () => {
    const id = await logCode("db.createUser({ user: 'svc', pwd: 'hunter2' })", 'command');

    expect(storedRequestText(id)).not.toContain('hunter2');
    expect(model.getActivity(id, undefined)?.activity.command).toContain('db.createUser');
  });

  it('returns the redacted text to a reader too, not just to the database', async () => {
    const id = await logCode("db.createUser({ pwd: 'hunter2' })");

    expect(model.getActivity(id, undefined)?.request?.text).not.toContain('hunter2');
  });

  it('stores an ordinary query unchanged', async () => {
    const code = "db.orders.find({ status: { $ne: 'cancelled' } }).sort({ placedAt: -1 })";
    const id = await logCode(code);

    expect(storedRequestText(id)).toBe(code);
  });

  it('leaves a log with no query code alone', async () => {
    const id = await logCode();

    expect(storedRequestText(id)).toBeNull();
  });
});
