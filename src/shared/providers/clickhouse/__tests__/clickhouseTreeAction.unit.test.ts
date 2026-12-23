import { describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseActionStatement,
  clickhouseRenameProblem,
  isClickhouseSystemDatabase
} from '@shared/providers/clickhouse/clickhouseTreeAction';
import { SqlTreeActionRefusal } from '@shared/providers/sql/sqlTreeAction';
import {
  clickhouseActionTarget,
  clickhouseDatabasePrecheck,
  clickhouseSqlAdapter
} from '@sidecar/providers/clickhouse/run/clickhouseSqlAdapter';
import { SERVER_USER_READONLY_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';

/**
 * The ClickHouse tree's Drop and Clear All Rows: the statement from the action and the locator,
 * quoted names, no SYNC and no ON CLUSTER, and the refusals.
 */

const object = (
  kind: Exclude<ClickhouseLocator['kind'], 'database'>,
  name = 'hits',
  database = 'events'
): ClickhouseLocator => ({ version: 1, providerId: 'clickhouse', kind, database, name });

const database = (name: string): ClickhouseLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database: name
});

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof SqlTreeActionRefusal) return error.message;
    throw error;
  }
  throw new Error('not refused');
};

describe('clickhouseActionStatement', () => {
  it('builds TRUNCATE for a table and DROP ... IF EXISTS for each kind, quoted', () => {
    expect(clickhouseActionStatement('truncate', object('table'))).toBe(
      'TRUNCATE TABLE `events`.`hits`'
    );
    expect(clickhouseActionStatement('drop', object('table'))).toBe(
      'DROP TABLE IF EXISTS `events`.`hits`'
    );
    expect(clickhouseActionStatement('drop', object('view'))).toBe(
      'DROP VIEW IF EXISTS `events`.`hits`'
    );
    // A materialized view drops with DROP VIEW.
    expect(clickhouseActionStatement('drop', object('materialized-view'))).toBe(
      'DROP VIEW IF EXISTS `events`.`hits`'
    );
    expect(clickhouseActionStatement('drop', object('dictionary'))).toBe(
      'DROP DICTIONARY IF EXISTS `events`.`hits`'
    );
    // A backtick, a backslash, a dot and a space stay inside the quotes.
    expect(clickhouseActionStatement('drop', object('table', 'odd`n\\a.m e', 'my db'))).toBe(
      'DROP TABLE IF EXISTS `my db`.`odd\\`n\\\\a.m e`'
    );
  });

  it('refuses Clear All Rows of a view, a database and a system database', () => {
    expect(refusal(() => clickhouseActionStatement('truncate', object('view')))).toBe(
      'Clear All Rows is for a table.'
    );
    expect(refusal(() => clickhouseActionStatement('truncate', database('events')))).toBe(
      'Clear All Rows is for a table.'
    );
    for (const database of ['system', 'information_schema', 'INFORMATION_SCHEMA']) {
      expect(isClickhouseSystemDatabase(database)).toBe(true);
      expect(refusal(() => clickhouseActionStatement('drop', object('table', 't', database)))).toBe(
        `The system database ${database} cannot be changed from the tree.`
      );
    }
  });

  it('builds RENAME TABLE for a table and the two views, RENAME DICTIONARY, in one database', () => {
    expect(clickhouseActionStatement('rename', object('table'), 'visits')).toBe(
      'RENAME TABLE `events`.`hits` TO `events`.`visits`'
    );
    expect(clickhouseActionStatement('rename', object('view'), 'v2')).toBe(
      'RENAME TABLE `events`.`hits` TO `events`.`v2`'
    );
    expect(clickhouseActionStatement('rename', object('materialized-view'), 'mv2')).toBe(
      'RENAME TABLE `events`.`hits` TO `events`.`mv2`'
    );
    expect(clickhouseActionStatement('rename', object('dictionary'), 'd`2')).toBe(
      'RENAME DICTIONARY `events`.`hits` TO `events`.`d\\`2`'
    );
    // A dot, a slash and a backslash are names; the length is the server's to check.
    expect(clickhouseActionStatement('rename', object('table'), 'a.b/c\\d')).toBe(
      'RENAME TABLE `events`.`hits` TO `events`.`a.b/c\\\\d`'
    );
    expect(clickhouseActionStatement('rename', object('table'), 'x'.repeat(300))).toContain(
      'x'.repeat(300)
    );
  });

  it("builds a database's Drop and Rename; a system name is refused", () => {
    expect(clickhouseActionStatement('drop', database('old`db'))).toBe(
      'DROP DATABASE IF EXISTS `old\\`db`'
    );
    expect(clickhouseActionStatement('rename', database('events'), 'events 2')).toBe(
      'RENAME DATABASE `events` TO `events 2`'
    );
    expect(refusal(() => clickhouseActionStatement('rename', database('events'), 'system'))).toBe(
      'system is the name of a system database.'
    );
    expect(refusal(() => clickhouseActionStatement('drop', database('system')))).toBe(
      'The system database system cannot be changed from the tree.'
    );
  });

  it("the precheck refuses the connection's own database and a database that holds objects", async () => {
    const facts = (objects: number, isDefault: boolean) => async () => ({ objects, isDefault });
    const fails = async (run: Promise<void>) => {
      try {
        await run;
      } catch (error) {
        if (error instanceof SqlTreeActionRefusal) return error.message;
        throw error;
      }
      return null;
    };
    expect(
      await fails(clickhouseDatabasePrecheck(facts(0, true), 'c', 'rename', database('events')))
    ).toBe(
      "events is the connection's own database. Choose another database in the connection's settings first."
    );
    expect(
      await fails(clickhouseDatabasePrecheck(facts(2, false), 'c', 'drop', database('events')))
    ).toBe('Only an empty database can be dropped. events holds 2 tables, views or dictionaries.');
    // A rename of a database that holds tables moves them with it.
    expect(
      await fails(clickhouseDatabasePrecheck(facts(2, false), 'c', 'rename', database('events')))
    ).toBeNull();
    expect(
      await fails(clickhouseDatabasePrecheck(facts(0, false), 'c', 'drop', database('events')))
    ).toBeNull();
    // An object needs no check, and reads nothing.
    let reads = 0;
    const counted = async () => {
      reads++;
      return { objects: 1, isDefault: true };
    };
    expect(
      await fails(clickhouseDatabasePrecheck(counted, 'c', 'drop', object('table')))
    ).toBeNull();
    expect(reads).toBe(0);
  });

  it('the precheck refuses a server user with readonly 1 or 2 before the confirm', async () => {
    const precheckOf = (readonly: 0 | 1 | 2) => {
      const catalog = {
        describe: async () => {
          throw new Error('no describe');
        },
        // A class method that reads `this`: the adapter calls it on the catalog.
        level: readonly,
        async userReadonly(this: { level: 0 | 1 | 2 }) {
          return this.level;
        },
        async databaseFacts() {
          return { objects: 0, isDefault: false };
        }
      };
      const precheck = clickhouseSqlAdapter({ catalog }).actions?.precheck;
      if (!precheck) throw new Error('no precheck');
      return precheck;
    };
    for (const readonly of [1, 2] as const) {
      for (const [action, locator] of [
        ['drop', object('table')],
        ['truncate', object('table')],
        ['rename', database('events')]
      ] as const) {
        const refused = await precheckOf(readonly)('c', action, locator).then(
          () => null,
          (error: unknown) => (error instanceof SqlTreeActionRefusal ? error.message : error)
        );
        expect({ readonly, action, refused }).toEqual({
          readonly,
          action,
          refused: SERVER_USER_READONLY_TEXT
        });
      }
    }
    expect(await precheckOf(0)('c', 'drop', object('table'))).toBeUndefined();
    expect(await precheckOf(0)('c', 'drop', database('events'))).toBeUndefined();
  });

  it('refuses a bad new name', () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, 'Enter a new name.'],
      ['', 'Enter a new name.'],
      ['hits', 'The new name is the current name.'],
      ['a\0b', 'A name cannot hold a NUL character.'],
      [' hits2', 'A name cannot start or end with a space.'],
      ['hits2 ', 'A name cannot start or end with a space.']
    ];
    for (const [name, text] of cases) {
      expect(refusal(() => clickhouseActionStatement('rename', object('table'), name))).toBe(text);
    }
    expect(clickhouseRenameProblem('hits', 'Hits')).toBeNull();
  });

  it("the adapter's target binds the action and the locator, with no schema", () => {
    expect(clickhouseActionTarget('drop', object('table'))).toEqual({
      text: 'DROP TABLE IF EXISTS `events`.`hits`',
      database: 'events',
      schema: null,
      subject: `drop:${JSON.stringify([1, 'clickhouse', 'table', 'events', 'hits'])}`,
      kind: 'table',
      shownName: 'events.hits'
    });
    expect(clickhouseActionTarget('rename', object('view'), 'v2')).toMatchObject({
      text: 'RENAME TABLE `events`.`hits` TO `events`.`v2`',
      subject: `rename:${JSON.stringify([1, 'clickhouse', 'view', 'events', 'hits'])}`
    });
    expect(refusal(() => clickhouseActionTarget('drop', { kind: 'table' }))).toBe(
      'The target is not a ClickHouse object.'
    );
  });
});
