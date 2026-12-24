import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { PostgresqlLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import type { PostgresqlRunProfile } from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { postgresqlSessionControl } from '@sidecar/providers/postgresql/sessions/postgresqlSessionControl';
import { PostgresqlSessions } from '@sidecar/providers/postgresql/sessions/postgresqlSessions';

/**
 * A manual transaction's COMMIT and what it tells the clients: the data changed after any write,
 * and the catalog changed only when a statement that changes it ran in the transaction. A COMMIT of
 * DML only must not send `ddl`, or every open level of the tree lists again.
 */

function fakeLease() {
  const sent: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: (text: string) => {
      sent.push(text);
      // COMMIT answers its tag, as the server does.
      return Promise.resolve({ rows: [], command: text === 'COMMIT' ? 'COMMIT' : undefined });
    }
  });
  return {
    sent,
    lease: {
      client,
      connectionId: 'pg-1',
      database: 'shop',
      control: async () => undefined,
      release: () => {}
    } as unknown as PostgresqlLease
  };
}

const PROFILE = {
  id: 'pg-1',
  providerId: 'postgresql',
  name: 'Shop',
  target: {
    connectionId: 'pg-1',
    revision: 1,
    config: { accessMode: 'read-write', queryTimeoutMs: 30_000, resultCap: 1000 }
  },
  writeProtection: false
} as unknown as PostgresqlRunProfile;

function setup() {
  const sessions = new PostgresqlSessions({ acquire: async () => fakeLease().lease });
  const effects: SqlResult[] = [];
  const control = postgresqlSessionControl({
    sessions,
    writeReceipts: { markCommitPending: () => true, settle: () => true },
    currentRevision: () => 1,
    afterWrite: (_input, result) => effects.push(result)
  });
  /** A transaction that wrote: its receipt registered at the first write. */
  const write = (tabId: string) => sessions.setReceipt(tabId, `op-${tabId}`);
  return { sessions, control, effects, write };
}

describe('the COMMIT of a manual transaction (2.2.0)', () => {
  it('after DML only, it tells the clients the data changed, not the catalog', async () => {
    const { control, effects, write } = setup();
    await control.begin('t1', PROFILE, 'shop');
    write('t1');
    expect((await control.commit('t1', PROFILE, 1)).outcome).toBe('committed');
    expect(effects.map((result) => result.statementClass)).toEqual(['dml']);
  });

  it('after a statement that changes the catalog, it sends ddl', async () => {
    const { sessions, control, effects, write } = setup();
    await control.begin('t1', PROFILE, 'shop');
    write('t1');
    sessions.markCatalogChanged('t1');
    await control.commit('t1', PROFILE, 1);
    expect(effects.map((result) => result.statementClass)).toEqual(['ddl']);
  });

  it('the mark ends with its transaction: a COMMIT or a ROLLBACK resets it', async () => {
    const { sessions, control, effects, write } = setup();
    await control.begin('t1', PROFILE, 'shop');
    write('t1');
    sessions.markCatalogChanged('t1');
    await control.rollback('t1');
    expect(sessions.catalogChanged('t1')).toBe(false);
    await control.begin('t1', PROFILE, 'shop');
    expect(sessions.catalogChanged('t1')).toBe(false);
    sessions.markCatalogChanged('t1');
    write('t1');
    await control.commit('t1', PROFILE, 1);
    await control.begin('t1', PROFILE, 'shop');
    write('t1');
    await control.commit('t1', PROFILE, 1);
    expect(effects.map((result) => result.statementClass)).toEqual(['ddl', 'dml']);
  });
});
