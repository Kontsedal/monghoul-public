/**
 * The PostgreSQL harness's grid apply: one change of the result grid through the app's own path in
 * the built binary. It reads a row of its own in the read's transaction, captures the edit
 * snapshot, prepares and claims a batch, and runs it through the mutation executor and the write
 * executor; a second batch deletes the row, so no seeded row changes or moves.
 *
 * It takes the driver cycle's connection and write target (`driverChecks.ts`), so it needs the
 * same environment and the fixture's seed (`write_target`).
 */
import type pg from 'pg';
import type { PgRowChange } from '../../../src/shared/providers/postgresql/postgresqlEdit';
import {
  fieldOf,
  identityTypes
} from '../../../src/sidecar/providers/postgresql/client/postgresqlDriver';
import { columnsOf } from '../../../src/sidecar/providers/postgresql/contract/postgresqlResult';
import { captureEdit } from '../../../src/sidecar/providers/postgresql/writes/postgresqlEditCapture';
import { PostgresqlEditSnapshots } from '../../../src/sidecar/providers/postgresql/writes/postgresqlEditSnapshots';
import { createPostgresqlMutationExecutor } from '../../../src/sidecar/providers/postgresql/writes/postgresqlMutationExecutor';
import { PostgresqlMutations } from '../../../src/sidecar/providers/postgresql/writes/postgresqlMutations';
import type { PostgresqlWrites } from '../../../src/sidecar/providers/postgresql/writes/postgresqlWrites';

const ROW_ID = 999002;
const CONNECTION_ID = 'harness-write';

/** The write target of the driver cycle, as the profile resolves it. */
export interface GridTarget {
  connectionId: string;
  revision: number;
  config: { database: string; accessMode: 'read-write' | 'read-only' };
}

/** A receipt store in memory: the harness has no app store, and the outcome is in the result. */
function receiptsInMemory() {
  const phases: string[] = [];
  return {
    phases,
    register: () => ({ registered: true }),
    markExecuting: () => phases.push('executing') > 0,
    markCommitPending: () => phases.push('commit-pending') > 0,
    settle: (_operationId: string, outcome: string) => phases.push(outcome) > 0,
    get: () => null
  };
}

/** Reads the harness's row as the read executor does, and captures its edit snapshot. */
async function readAndCapture(
  client: pg.Client,
  snapshots: PostgresqlEditSnapshots,
  read: string,
  database: string
) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const answer = await client.query({
      text: `SELECT id, v, pad FROM write_target WHERE id = ${ROW_ID}`,
      rowMode: 'array',
      types: identityTypes
    } as pg.QueryArrayConfig);
    const columns = columnsOf(answer.fields.map(fieldOf), new Map());
    const outcome = await captureEdit(client, columns, answer.rows as (string | null)[][]);
    if (!outcome.ok) throw new Error(`the read is not editable: ${outcome.refusal}`);
    return snapshots.put(
      { operationId: read, connectionId: CONNECTION_ID, revision: 1, database },
      outcome.capture
    );
  } finally {
    await client.query('ROLLBACK');
  }
}

/**
 * Applies `changes` to the snapshot through the app's prepare, claim and mutation executor.
 * Answers the outcome and the receipt's phases.
 */
async function applyBatch(
  writes: Pick<PostgresqlWrites, 'run'>,
  target: GridTarget,
  read: string,
  snapshots: PostgresqlEditSnapshots,
  changes: (token: string) => PgRowChange[]
) {
  const snapshot = snapshots.snapshot(read);
  if (!snapshot) throw new Error('the snapshot is gone');
  const mutations = new PostgresqlMutations({
    snapshots,
    // The table did not change between the read and the prepare.
    fingerprint: async () => snapshot.capture.fingerprint
  });
  const prepared = await mutations.prepare({
    tabId: 'harness',
    operationId: read,
    connectionId: CONNECTION_ID,
    revision: 1,
    input: { snapshotId: snapshot.snapshotId, changes: changes(snapshot.tokens[0]!) }
  });
  const operationId = `${read}-apply`;
  const claim = mutations.claim('harness', prepared.previewId, operationId, prepared.digest);
  if (claim.kind !== 'claimed') throw new Error('the batch was not claimed');
  const receipts = receiptsInMemory();
  const executor = createPostgresqlMutationExecutor({
    writes,
    writeReceipts: receipts as never,
    mutations,
    snapshots,
    currentRevision: () => 1,
    afterWrite: () => {},
    broadcast: () => {}
  });
  const outcome = await executor.execute(
    {
      operationId,
      tabId: 'harness',
      profile: {
        id: CONNECTION_ID,
        providerId: 'postgresql',
        name: 'harness',
        target,
        storeResultDocs: 'off',
        writeProtection: false
      } as never,
      configRevision: 1,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'row-changes',
        database: target.config.database,
        mutationId: prepared.previewId,
        digest: prepared.digest
      },
      origin: 'user',
      owner: { kind: 'user' },
      policy: { snapshotId: snapshot.snapshotId },
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 100, timeoutMs: 30_000 },
      publication: 'mutation-receipt'
    } as never,
    {
      operationId,
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 30_000,
      startedAt: Date.now(),
      owner: { kind: 'user' },
      committing: () => {}
    } as never
  );
  return { outcome, phases: receipts.phases };
}

/** The grid apply cycle: an update of the harness's row through the grid's path, then its delete. */
export async function gridApplyCycle(
  client: pg.Client,
  writes: Pick<PostgresqlWrites, 'run'>,
  target: GridTarget
): Promise<{ update: string; delete: string }> {
  const storedValue = async () =>
    (await client.query(`SELECT v FROM write_target WHERE id = ${ROW_ID}`)).rows[0]?.v ?? null;
  await client.query(`DELETE FROM write_target WHERE id = ${ROW_ID}`);
  await client.query(`INSERT INTO write_target (id, v, pad) VALUES (${ROW_ID}, 1, 'harness-grid')`);
  try {
    const snapshots = new PostgresqlEditSnapshots();
    await readAndCapture(client, snapshots, 'harness-grid-read', target.config.database);
    const update = await applyBatch(writes, target, 'harness-grid-read', snapshots, (token) => [
      { kind: 'update', rowToken: token, values: { c1: { kind: 'value', text: '2' } } }
    ]);
    const changed = await storedValue();
    await readAndCapture(client, snapshots, 'harness-grid-read-2', target.config.database);
    const removed = await applyBatch(writes, target, 'harness-grid-read-2', snapshots, (token) => [
      { kind: 'delete', rowToken: token }
    ]);
    const after = await storedValue();
    const facts = [
      update.outcome.status,
      update.outcome.result.writeOutcome,
      update.phases,
      changed,
      removed.outcome.result.writeOutcome,
      after
    ];
    const expected = [
      'success',
      'committed',
      ['executing', 'commit-pending', 'committed'],
      2,
      'committed',
      null
    ];
    if (JSON.stringify(facts) !== JSON.stringify(expected)) {
      throw new Error(`grid apply: ${JSON.stringify(facts)} is not ${JSON.stringify(expected)}`);
    }
    return {
      update: update.outcome.result.writeOutcome ?? '',
      delete: removed.outcome.result.writeOutcome ?? ''
    };
  } finally {
    await client.query(`DELETE FROM write_target WHERE id = ${ROW_ID}`).catch(() => {});
  }
}
