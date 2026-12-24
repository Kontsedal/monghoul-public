import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { sidebarNodesStage } from '@sidecar/platform/storage/stages/sidebarNodes';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m04-sidebar-nodes` on the v1 fixtures: once, it removes the orphan and duplicate item
 * nodes and adds the missing ones, as v1's read did, and touches nothing else.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = sidebarNodesStage.id;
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

type Node = {
  id: string;
  section: string;
  item_id: string | null;
  sort_order: number;
  parent_id: string | null;
};
const nodes = (sqlite: Database) =>
  sqlite
    .query('SELECT id, section, item_id, sort_order, parent_id FROM sidebar_tree_nodes ORDER BY id')
    .all() as Node[];

/** Each section's items in the order the stage adds their nodes. */
const ITEMS: Record<string, string> = {
  connections: 'SELECT id FROM connections ORDER BY sort_order, created_at, rowid',
  favorites: 'SELECT id FROM favorite_queries ORDER BY created_at, rowid',
  pinned: 'SELECT id FROM pinned_collections ORDER BY created_at, rowid'
};

describe('m04-sidebar-nodes on the v1 fixtures', () => {
  it('runs right after the catalog listings stage', () => {
    expect(INDEX).toBe(STAGES.findIndex((s) => s.id === 'm04-mongodb-catalog-listings') + 1);
  });

  for (const fixture of ALL) {
    it(`${fixture}: removes an orphan and a second node of one item, adds the missing ones`, () => {
      const sqlite = load(fixture);
      run(sqlite, EARLIER);
      const now = Math.floor(Date.now() / 1000);
      const insert = sqlite.query(
        `INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
         VALUES (?, ?, ?, NULL, ?, NULL, 0, ?, ?)`
      );
      // An orphan in each section, a folder (kept), and a second node of a real connection.
      insert.run('orphan-conn', 'connections', 'connection', 90, 'no-such-connection', now);
      insert.run('orphan-fav', 'favorites', 'favorite_query', 91, 'no-such-favorite', now);
      insert.run('orphan-pin', 'pinned', 'pinned_collection', 92, 'no-such-pin', now);
      sqlite
        .query(
          `INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
           VALUES ('a-folder', 'connections', 'folder', NULL, 93, 'Folder', 0, NULL, ?)`
        )
        .run(now);
      const [connection] = sqlite.query('SELECT id FROM connections ORDER BY id').all() as {
        id: string;
      }[];
      if (connection) {
        insert.run('first-node', 'connections', 'connection', 0, connection.id, now);
        insert.run('second-node', 'connections', 'connection', 95, connection.id, now);
      }
      const before = nodes(sqlite);
      const removedIds = new Set(['orphan-conn', 'orphan-fav', 'orphan-pin']);
      // A connection may already have had a node in the fixture: the earliest by sort order stays.
      if (connection) {
        const ofConnection = before
          .filter((n) => n.item_id === connection.id)
          .sort((x, y) => x.sort_order - y.sort_order);
        for (const later of ofConnection.slice(1)) removedIds.add(later.id);
      }

      const kept = before.filter((n) => !removedIds.has(n.id));

      expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

      const after = nodes(sqlite);
      const keptIds = new Set(kept.map((n) => n.id));
      // Every kept node as it was.
      expect(after.filter((n) => keptIds.has(n.id))).toEqual(kept);
      // One node for each item that had none, at its section's root, after the root's last
      // order, in the items' order.
      let added = 0;
      for (const [section, query] of Object.entries(ITEMS)) {
        const had = new Set(kept.filter((n) => n.section === section).map((n) => n.item_id));
        const missing = (sqlite.query(query).all() as { id: string }[])
          .map((row) => row.id)
          .filter((id) => !had.has(id));
        const rootMax = Math.max(
          -1,
          ...kept
            .filter((n) => n.section === section && n.parent_id === null)
            .map((n) => n.sort_order)
        );
        const fresh = after
          .filter((n) => n.section === section && !keptIds.has(n.id))
          .sort((x, y) => x.sort_order - y.sort_order);
        expect(fresh.map((n) => [n.item_id, n.sort_order, n.parent_id])).toEqual(
          missing.map((id, i) => [id, rootMax + 1 + i, null])
        );
        added += missing.length;
      }
      const ledger = readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID);
      expect(JSON.parse(ledger?.details ?? '{}')).toEqual({
        orphans: 3,
        duplicates: removedIds.size - 3,
        added
      });
      sqlite.close();
    });
  }

  it('a second run applies nothing', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, THROUGH);
    expect(run(sqlite, THROUGH)).toEqual([]);
    sqlite.close();
  });
});

describe('m04-sidebar-nodes adds the missing nodes in v1 order', () => {
  it('a connection with no node gets one after the root (not after a child), by sort order then creation', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, EARLIER);
    sqlite.exec('DELETE FROM sidebar_tree_nodes');
    sqlite.exec(
      `INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
       VALUES ('f', 'connections', 'folder', NULL, 4, 'F', 0, NULL, 0),
              ('child', 'connections', 'folder', 'f', 50, 'C', 0, NULL, 0)`
    );
    const ids = (
      sqlite.query('SELECT id FROM connections ORDER BY sort_order, created_at, rowid').all() as {
        id: string;
      }[]
    ).map((row) => row.id);

    run(sqlite, THROUGH);

    const shown = sqlite
      .query(
        "SELECT item_id AS itemId, sort_order AS sortOrder FROM sidebar_tree_nodes WHERE section = 'connections' AND item_id IS NOT NULL ORDER BY sort_order"
      )
      .all();
    expect(shown).toEqual(ids.map((itemId, i) => ({ itemId, sortOrder: 5 + i })));
    sqlite.close();
  });
});
