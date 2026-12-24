import { describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  isMaintenanceCommand,
  sqlWriteEffects
} from '@sidecar/providers/sql/writes/sqlWriteEffects';

/**
 * What a PostgreSQL write changes outside its result: every write tells the clients the data
 * changed; a DDL also marks the catalog stale and removes the profile's stored Browse parts, so the
 * next Browse does not read old columns.
 */

function setup() {
  const calls: string[] = [];
  const effects = sqlWriteEffects({
    listing: 'postgresql',
    cache: { markProfileStale: (id) => calls.push(`stale ${id}`) },
    broadcast: (event) => calls.push(event.type),
    descriptions: { forgetProfile: (id) => calls.push(`forget ${id}`) }
  });
  const run = (statementClass: SqlResult['statementClass'], command?: string) =>
    effects({ profile: { id: 'pg1' }, request: { database: 'shop' } }, {
      operationId: 'op1',
      statementClass,
      ...(command === undefined ? {} : { command })
    } as SqlResult);
  return { calls, run };
}

describe('sqlWriteEffects', () => {
  it("a DDL marks the catalog stale and forgets the profile's stored Browse parts", () => {
    const { calls, run } = setup();
    run('ddl');
    expect(calls).toEqual([
      'providerData:changed',
      'stale pg1',
      'forget pg1',
      'providerCatalog:invalidate'
    ]);
  });

  it('2.1.0: a maintenance command changes the data, and leaves the catalog current', () => {
    for (const command of [
      'ANALYZE',
      'VACUUM',
      'REINDEX',
      'CLUSTER',
      'REFRESH MATERIALIZED VIEW',
      // The pg driver's tag of REFRESH MATERIALIZED VIEW keeps its first word.
      'REFRESH',
      'OPTIMIZE TABLE'
    ]) {
      const { calls, run } = setup();
      run('ddl', command);
      expect(calls, command).toEqual(['providerData:changed']);
    }
    // A structural command still marks it stale.
    const { calls, run } = setup();
    run('ddl', 'CREATE TABLE');
    expect(calls).toContain('stale pg1');
  });

  it('2.2.0: a DDL with no command marks the catalog stale; the executor gives the planned one', () => {
    // An unknown outcome carries no command of its own: with none, the effect cannot tell an
    // ANALYZE from a CREATE TABLE, so the PostgreSQL executor sends the plan's command.
    const bare = setup();
    bare.run('ddl');
    expect(bare.calls).toContain('stale pg1');
    const planned = setup();
    planned.run('ddl', 'ANALYZE');
    expect(planned.calls).toEqual(['providerData:changed']);
  });

  it('tells a maintenance command by its first words only', () => {
    expect(isMaintenanceCommand('analyze')).toBe(true);
    expect(isMaintenanceCommand('REFRESH MATERIALIZED VIEW')).toBe(true);
    expect(isMaintenanceCommand('ANALYZED')).toBe(false);
    expect(isMaintenanceCommand('ALTER TABLE')).toBe(false);
    expect(isMaintenanceCommand('PRAGMA')).toBe(false);
    expect(isMaintenanceCommand(undefined)).toBe(false);
  });

  it('a DML changes the data only', () => {
    const { calls, run } = setup();
    run('dml');
    expect(calls).toEqual(['providerData:changed']);
  });

  it("PostgreSQL names the draft's database; a ClickHouse write names none", () => {
    const events: AtomicEvent[] = [];
    const of = (wholeConnection: boolean) =>
      sqlWriteEffects({
        listing: wholeConnection ? 'clickhouse' : 'postgresql',
        cache: { markProfileStale: () => {} },
        broadcast: (event) => events.push(event),
        ...(wholeConnection ? { wholeConnection } : {})
      });
    const result = { operationId: 'op1', statementClass: 'dml' } as SqlResult;
    of(false)({ profile: { id: 'pg1' }, request: { database: 'shop' } }, result);
    // `INSERT INTO other.t` from a draft of `default`: every database of the connection hears it.
    of(true)({ profile: { id: 'ch1' }, request: { database: 'default' } }, result);
    const payloads: unknown[] = events.map((event) => ('payload' in event ? event.payload : null));
    expect(payloads).toEqual([
      { connectionId: 'pg1', database: 'shop', operationId: 'op1' },
      { connectionId: 'ch1', operationId: 'op1' }
    ]);
  });
});
