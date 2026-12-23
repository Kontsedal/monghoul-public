import type { SidebarTargetKind } from '@renderer/features/sidebar/menu/sidebar.actions';
import {
  type CatalogHandlerActions,
  catalogActionHandlers
} from '@renderer/features/sidebar/menu/sidebar.catalogHandlers';
import type { ContextMenuTarget } from '@renderer/features/sidebar/sidebar.types';
import { describe, expect, it } from 'vitest';

/**
 * The catalog and SQL table actions send a target to its engine's handler. Each row of a table
 * below names the one handler a target kind reaches; every other kind reaches none, so a menu
 * row on the wrong engine does nothing rather than run another engine's action.
 */

const ALL_KINDS: readonly SidebarTargetKind[] = [
  'connection',
  'hiddenRow',
  'database',
  'collection',
  'indexes',
  'schema',
  'validation',
  'index',
  'postgresqlRoot',
  'postgresqlDatabase',
  'postgresqlSchema',
  'postgresqlGroup',
  'postgresqlObject',
  'postgresqlPin',
  'catalogStatus',
  'clickhouseRoot',
  'clickhouseDatabase',
  'clickhouseObject',
  'clickhousePin',
  'sqliteRoot',
  'sqliteObject',
  'sqlitePin',
  'redisRoot',
  'redisDatabase',
  'redisPin',
  'favorite'
];

const ENGINES = ['postgresql', 'clickhouse', 'sqlite', 'redis', 'tableDesign'] as const;

/** Actions that record each call as `engine.method` or `method`, with its arguments. */
function recordingActions() {
  const calls: Array<{ handler: string; args: unknown[] }> = [];
  const record =
    (handler: string) =>
    (...args: unknown[]) => {
      calls.push({ handler, args });
      return handler;
    };
  const groups = new Map(
    ENGINES.map((engine) => [
      engine,
      new Proxy({}, { get: (_, method) => record(`${engine}.${String(method)}`) })
    ])
  );
  const actions = new Proxy({} as CatalogHandlerActions, {
    get: (_, name) => groups.get(name as (typeof ENGINES)[number]) ?? record(String(name))
  });
  return { actions, calls };
}

const targetOf = (type: SidebarTargetKind) =>
  ({ type, connectionId: 'c1', rowId: `row:${type}` }) as unknown as ContextMenuTarget;

type ActionId = keyof ReturnType<typeof catalogActionHandlers>;

/** For each action, the handler each kind reaches. A kind not named reaches nothing. */
const ROUTES: Record<
  Exclude<ActionId, 'catalog.hide' | 'catalog.show'>,
  Partial<Record<SidebarTargetKind, string>>
> = {
  'catalog.refreshAll': Object.fromEntries(ALL_KINDS.map((kind) => [kind, 'refreshAll'])),
  'catalog.refresh': {
    connection: 'refreshConnection',
    database: 'refreshDatabase',
    indexes: 'refreshIndexes',
    postgresqlRoot: 'postgresql.refresh',
    postgresqlDatabase: 'postgresql.refresh',
    postgresqlSchema: 'postgresql.refresh',
    postgresqlGroup: 'postgresql.refresh',
    postgresqlObject: 'postgresql.refresh',
    clickhouseRoot: 'clickhouse.refresh',
    clickhouseDatabase: 'clickhouse.refresh',
    clickhouseObject: 'clickhouse.refresh',
    sqliteRoot: 'sqlite.refresh',
    sqliteObject: 'sqlite.refresh',
    redisRoot: 'redis.refresh',
    redisDatabase: 'redis.refresh'
  },
  'catalog.copyIdentifier': {
    database: 'copyName',
    collection: 'copyName',
    postgresqlDatabase: 'postgresql.copyIdentifier',
    postgresqlSchema: 'postgresql.copyIdentifier',
    postgresqlObject: 'postgresql.copyIdentifier',
    postgresqlPin: 'postgresql.copyIdentifier',
    clickhouseDatabase: 'clickhouse.copyIdentifier',
    clickhouseObject: 'clickhouse.copyIdentifier',
    clickhousePin: 'clickhouse.copyIdentifier',
    sqliteObject: 'sqlite.copyIdentifier',
    sqlitePin: 'sqlite.copyIdentifier',
    redisDatabase: 'redis.copyIdentifier',
    redisPin: 'redis.copyIdentifier'
  },
  'catalog.copyDdl': {
    postgresqlObject: 'postgresql.copyDdl',
    postgresqlPin: 'postgresql.copyDdl',
    clickhouseObject: 'clickhouse.copyDdl',
    clickhousePin: 'clickhouse.copyDdl',
    sqliteObject: 'sqlite.copyDdl',
    sqlitePin: 'sqlite.copyDdl'
  },
  'catalog.browse': {
    postgresqlObject: 'postgresql.browse',
    postgresqlPin: 'postgresql.browse',
    clickhouseObject: 'clickhouse.browse',
    clickhousePin: 'clickhouse.browse',
    sqliteObject: 'sqlite.browse',
    sqlitePin: 'sqlite.browse'
  },
  'catalog.openDetails': {
    postgresqlObject: 'postgresql.openDetails',
    postgresqlPin: 'postgresql.openDetails',
    clickhouseObject: 'clickhouse.openDetails',
    clickhousePin: 'clickhouse.openDetails',
    sqliteObject: 'sqlite.openDetails',
    sqlitePin: 'sqlite.openDetails'
  },
  'sql.table.import': {
    postgresqlObject: 'postgresql.importTable',
    clickhouseObject: 'clickhouse.importTable',
    sqliteObject: 'sqlite.importTable'
  },
  'sql.table.generate': {
    postgresqlObject: 'postgresql.generateData',
    clickhouseObject: 'clickhouse.generateData',
    sqliteObject: 'sqlite.generateData'
  },
  'sql.table.export': {
    postgresqlObject: 'postgresql.exportTable',
    postgresqlPin: 'postgresql.exportTable',
    clickhouseObject: 'clickhouse.exportTable',
    clickhousePin: 'clickhouse.exportTable',
    sqliteObject: 'sqlite.exportTable',
    sqlitePin: 'sqlite.exportTable'
  },
  'sql.table.create': {
    sqliteRoot: 'tableDesign.createTable',
    postgresqlSchema: 'tableDesign.createTable',
    postgresqlDatabase: 'tableDesign.createTable',
    clickhouseDatabase: 'tableDesign.createTable'
  },
  'sql.table.addColumn': {
    postgresqlObject: 'tableDesign.addColumn',
    clickhouseObject: 'tableDesign.addColumn',
    sqliteObject: 'tableDesign.addColumn'
  },
  'sql.table.createIndex': {
    postgresqlObject: 'tableDesign.createIndex',
    clickhouseObject: 'tableDesign.createIndex',
    sqliteObject: 'tableDesign.createIndex'
  },
  'sql.table.createLike': {
    postgresqlObject: 'tableDesign.createTableLike',
    clickhouseObject: 'tableDesign.createTableLike',
    sqliteObject: 'tableDesign.createTableLike'
  },
  'sql.table.copyAs': {
    postgresqlObject: 'tableDesign.copyAs',
    clickhouseObject: 'tableDesign.copyAs',
    sqliteObject: 'tableDesign.copyAs'
  },
  'sql.table.maintenance': {
    postgresqlObject: 'tableDesign.maintenance',
    clickhouseObject: 'tableDesign.maintenance',
    sqliteObject: 'tableDesign.maintenance'
  },
  'sql.table.schema': {
    postgresqlObject: 'postgresql.openSchema',
    postgresqlPin: 'postgresql.openSchema',
    clickhouseObject: 'clickhouse.openSchema',
    clickhousePin: 'clickhouse.openSchema',
    sqliteObject: 'sqlite.openSchema',
    sqlitePin: 'sqlite.openSchema'
  },
  'catalog.truncate': {
    postgresqlObject: 'postgresql.truncate',
    clickhouseObject: 'clickhouse.truncate',
    sqliteObject: 'sqlite.truncate'
  },
  'catalog.rename': {
    postgresqlObject: 'postgresql.rename',
    postgresqlSchema: 'postgresql.rename',
    clickhouseObject: 'clickhouse.rename',
    clickhouseDatabase: 'clickhouse.rename',
    sqliteObject: 'sqlite.rename'
  },
  'catalog.drop': {
    postgresqlObject: 'postgresql.dropObject',
    postgresqlSchema: 'postgresql.dropObject',
    clickhouseObject: 'clickhouse.dropObject',
    clickhouseDatabase: 'clickhouse.dropObject',
    sqliteObject: 'sqlite.dropObject'
  },
  'sql.database.export': {
    postgresqlDatabase: 'postgresql.exportDatabase',
    clickhouseDatabase: 'clickhouse.exportDatabase',
    sqliteRoot: 'sqlite.exportDatabase'
  },
  'catalog.collapse': { postgresqlGroup: 'postgresql.collapse' },
  'catalog.retry': Object.fromEntries(ALL_KINDS.map((kind) => [kind, 'postgresql.runStatus'])),
  'catalog.loadMore': Object.fromEntries(ALL_KINDS.map((kind) => [kind, 'postgresql.runStatus']))
};

describe('each action reaches the handler of the target’s engine, and no other', () => {
  for (const [action, route] of Object.entries(ROUTES)) {
    it(action, () => {
      const reached = ALL_KINDS.map((kind) => {
        const { actions, calls } = recordingActions();
        const target = targetOf(kind);
        const handlers = catalogActionHandlers(actions);
        const result = handlers[action as ActionId](target, 'verb');
        // The handler gets the target it was given, unchanged.
        for (const call of calls) expect(call.args[0]).toBe(target);
        expect(result).toBe(calls[0]?.handler);
        return [kind, calls.map((call) => call.handler).join(',') || undefined] as const;
      });
      const expected = ALL_KINDS.map((kind) => [kind, route[kind]] as const);
      expect(reached).toEqual(expected);
    });
  }
});

describe('the arguments past the target', () => {
  it('Copy as passes its verb, and a maintenance row its command', () => {
    const { actions, calls } = recordingActions();
    const handlers = catalogActionHandlers(actions);
    handlers['sql.table.copyAs'](targetOf('sqliteObject'), 'insert');
    handlers['sql.table.maintenance'](targetOf('postgresqlObject'), 'vacuum-analyze');
    expect(calls.map((call) => [call.handler, call.args[1]])).toEqual([
      ['tableDesign.copyAs', 'insert'],
      ['tableDesign.maintenance', 'vacuum-analyze']
    ]);
  });

  it('Hide and Show Again pass the target with the change they make, for any kind', () => {
    const { actions, calls } = recordingActions();
    const handlers = catalogActionHandlers(actions);
    const collection = targetOf('collection');
    const table = targetOf('clickhouseObject');
    handlers['catalog.hide'](collection);
    handlers['catalog.show'](table);
    expect(calls).toEqual([
      { handler: 'changeVisibility', args: [collection, 'hide'] },
      { handler: 'changeVisibility', args: [table, 'show'] }
    ]);
  });
});
