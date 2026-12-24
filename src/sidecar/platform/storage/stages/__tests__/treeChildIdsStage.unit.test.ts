import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TREE_ID_SEPARATOR as RS } from '@shared/tree/treeIdSeparator';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { treeChildIdsStage } from '@sidecar/platform/storage/stages/treeChildIds';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m04-tree-child-ids` on the v1 fixtures: once, it maps v1's suffix IDs of a
 * collection's child rows in `ui_state.expanded_tree_items` to their prefix shape, and touches
 * nothing else.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const SEEDED = ALL.find((file) => file.startsWith('seeded/')) as string;
const STAGE_ID = treeChildIdsStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[]) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

/** Stores `value` as the expansion text of the one `ui_state` row, which it adds if missing. */
function setExpanded(sqlite: Database, value: string | null): void {
  sqlite.exec(
    'INSERT INTO ui_state (id, updated_at) SELECT 1, 0 WHERE NOT EXISTS (SELECT 1 FROM ui_state)'
  );
  sqlite.query('UPDATE ui_state SET expanded_tree_items = ?').run(value);
}

const expandedText = (sqlite: Database) =>
  (sqlite.query('SELECT expanded_tree_items AS items FROM ui_state').get() as { items: string })
    .items;

const uiStateRow = (sqlite: Database) =>
  sqlite.query('SELECT rowid, * FROM ui_state ORDER BY rowid').all() as Record<string, unknown>[];

const ledgerDetails = (sqlite: Database) =>
  JSON.parse(
    readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID)?.details ?? '{}'
  ) as unknown;

const coll = (name: string, db = 'shop', conn = 'c1') => `collection:${conn}${RS}${db}${RS}${name}`;
const dbId = (name: string, conn = 'c1') => `db:${conn}${RS}${name}`;

/** v1's saved IDs, each with the ID the stage must leave. */
const V1_TO_HEAD: [string, string][] = [
  ['connection:c1', 'connection:c1'],
  [dbId('shop'), dbId('shop')],
  [coll('orders'), coll('orders')],
  [`${coll('orders')}:indexes`, `indexes:${coll('orders')}`],
  [`${coll('orders')}:schema`, `schema:${coll('orders')}`],
  [`${coll('orders')}:validation`, `validation:${coll('orders')}`],
  [`${coll('orders')}:index:0`, `index:0:${coll('orders')}`],
  [`${coll('orders')}:index:12`, `index:12:${coll('orders')}`],
  // A collection whose name already holds a child-like part: v1 read the last suffix.
  [`${coll('a:index:3')}:indexes`, `indexes:${coll('a:index:3')}`],
  [`${coll('a:indexes')}:index:1`, `index:1:${coll('a:indexes')}`],
  // A database ID never maps, whatever its name ends in.
  [dbId('foo:schema'), dbId('foo:schema')],
  [dbId('foo:indexes'), dbId('foo:indexes')],
  [dbId('foo:index:0'), dbId('foo:index:0')],
  // Not v1's index pattern: no digits, or no collection prefix.
  [`${coll('orders')}:index:abc`, `${coll('orders')}:index:abc`],
  [`${coll('orders')}:index:`, `${coll('orders')}:index:`],
  [`other:x${RS}y:indexes`, `other:x${RS}y:indexes`],
  ['3f1c-folder-uuid', '3f1c-folder-uuid'],
  ['folder:f1', 'folder:f1']
];
const MAPPED = V1_TO_HEAD.filter(([from, to]) => from !== to).length;

describe('m04-tree-child-ids on the v1 fixtures', () => {
  it('runs right after the sidebar nodes stage', () => {
    expect(INDEX).toBe(STAGES.findIndex((s) => s.id === 'm04-sidebar-nodes') + 1);
  });

  for (const fixture of ALL) {
    it(`${fixture}: each old child ID maps to its new ID; a database and a collection ID do not change`, () => {
      const sqlite = load(fixture);
      run(sqlite, EARLIER);
      // A value that is not text is kept as it is, in its place.
      setExpanded(sqlite, JSON.stringify([...V1_TO_HEAD.map(([from]) => from), 7, null]));
      const before = uiStateRow(sqlite);

      expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

      expect(JSON.parse(expandedText(sqlite))).toEqual([
        ...V1_TO_HEAD.map(([, to]) => to),
        7,
        null
      ]);
      // Only the expansion column changed.
      const strip = (rows: Record<string, unknown>[]) =>
        rows.map(({ expanded_tree_items: _, ...rest }) => rest);
      expect(strip(uiStateRow(sqlite))).toEqual(strip(before));
      expect(ledgerDetails(sqlite)).toEqual({ mapped: MAPPED, unreadable: 0 });
      sqlite.close();
    });
  }

  it('a v1 fixture as it ships: its expansion holds no child row, and the stage writes nothing', () => {
    const sqlite = load(SEEDED);
    run(sqlite, EARLIER);
    const before = uiStateRow(sqlite);
    run(sqlite, THROUGH);
    expect(uiStateRow(sqlite)).toEqual(before);
    expect(ledgerDetails(sqlite)).toEqual({ mapped: 0, unreadable: 0 });
    sqlite.close();
  });

  it('a database named foo:schema keeps its ID', () => {
    const sqlite = load(SEEDED);
    run(sqlite, EARLIER);
    const ids = [dbId('foo:schema'), `${coll('x', 'foo:schema')}:schema`];
    setExpanded(sqlite, JSON.stringify(ids));
    run(sqlite, THROUGH);
    expect(JSON.parse(expandedText(sqlite))).toEqual([
      dbId('foo:schema'),
      `schema:${coll('x', 'foo:schema')}`
    ]);
    sqlite.close();
  });

  it('the stage is idempotent on a second run of its body', () => {
    const sqlite = load(SEEDED);
    run(sqlite, EARLIER);
    setExpanded(sqlite, JSON.stringify(V1_TO_HEAD.map(([from]) => from)));
    run(sqlite, THROUGH);
    const once = expandedText(sqlite);

    sqlite.exec('BEGIN');
    expect(treeChildIdsStage.apply(sqlite)).toEqual({ mapped: 0, unreadable: 0 });
    sqlite.exec('COMMIT');

    expect(expandedText(sqlite)).toBe(once);
    sqlite.close();
  });

  it('a row with nothing to map is not written: its text keeps its bytes', () => {
    const sqlite = load(SEEDED);
    run(sqlite, EARLIER);
    const text = `[ "connection:c1",  "${coll('orders').replaceAll(RS, '\\u001e')}" ]`;
    setExpanded(sqlite, text);
    run(sqlite, THROUGH);
    expect(expandedText(sqlite)).toBe(text);
    sqlite.close();
  });

  it('a value that is not a JSON list stays as it is, and is counted', () => {
    for (const text of ['not json', '{"a":1}', 'null', '"connection:c1"', null]) {
      const sqlite = load(SEEDED);
      run(sqlite, EARLIER);
      setExpanded(sqlite, text);
      run(sqlite, THROUGH);
      expect([text, expandedText(sqlite)]).toEqual([text, text as string]);
      expect([text, ledgerDetails(sqlite)]).toEqual([
        text,
        { mapped: 0, unreadable: text === null ? 0 : 1 }
      ]);
      sqlite.close();
    }
  });

  it('a second run applies nothing', () => {
    const sqlite = load(SEEDED);
    run(sqlite, THROUGH);
    expect(run(sqlite, THROUGH)).toEqual([]);
    sqlite.close();
  });
});
