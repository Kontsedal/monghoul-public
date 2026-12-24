import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  ColumnDesign,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { DESIGN_READ_ONLY_TEXT } from '@sidecar/query/actions/providerDesignActions';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The table dialogs' writes on a SQLite file: Create Table, Add Column, Create Index and Analyze
 * run through `prepareDesign` and `executeDesign` on a copy of a seed file, and a read-only profile
 * is refused before a review.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let operations = 0;

beforeAll(() => {
  setBundlePath(ENTRY);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-design-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-design-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${Math.random().toString(36).slice(2, 8)}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile(accessMode: 'read-write' | 'read-only' = 'read-write') {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Local ${accessMode}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

function column(over: Partial<ColumnDesign>): ColumnDesign {
  return {
    name: 'c',
    type: 'TEXT',
    nullable: true,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    autoincrement: false,
    ...over
  };
}

async function act(connectionId: string, design: TableDesign) {
  const review = await app.caller.providerActions.prepareDesign({ connectionId, design });
  const answer = await app.caller.providerActions.executeDesign({
    connectionId,
    design,
    operationId: `sqlite-design-${++operations}`,
    writeReviewToken: review.token
  });
  return { review, answer };
}

const table = { providerId: 'sqlite' as const, table: 'orders' };

describe('the table dialogs on SQLite', () => {
  it('creates a table, adds a column, creates an index and analyzes', async () => {
    const connectionId = await profile();
    const steps: TableDesign[] = [
      {
        action: 'create-table',
        target: { providerId: 'sqlite' },
        name: 'orders',
        ifNotExists: false,
        strict: true,
        columns: [
          column({ name: 'id', type: 'INTEGER', primaryKey: true }),
          column({ name: 'status', nullable: false, defaultExpression: "'new'" }),
          column({
            name: 'customer_id',
            type: 'INTEGER',
            references: { schema: '', table: 'customers', column: 'id' }
          })
        ]
      },
      {
        action: 'add-column',
        target: table,
        column: column({ name: 'flag', type: 'INTEGER', nullable: false, defaultExpression: '0' })
      },
      {
        action: 'create-index',
        target: table,
        name: 'orders_status_idx',
        keys: [{ kind: 'column', value: 'status', direction: 'asc', nulls: null }],
        unique: false,
        where: "status <> 'gone'"
      },
      { action: 'analyze', target: table }
    ];
    const commands: string[] = [];
    for (const design of steps) {
      const { review, answer } = await act(connectionId, design);
      expect({ action: design.action, answer }).toMatchObject({
        action: design.action,
        answer: { status: 'success' }
      });
      commands.push(review.command);
    }
    // SQLite's planner names the verb only.
    expect(commands).toEqual(['CREATE', 'ALTER', 'CREATE', 'ANALYZE']);
    const db = new Database(file, { readonly: true });
    const columns = db.query("SELECT name FROM pragma_table_info('orders')").all();
    const indexes = db.query("SELECT name FROM pragma_index_list('orders')").all();
    db.close();
    expect(columns).toEqual([
      { name: 'id' },
      { name: 'status' },
      { name: 'customer_id' },
      { name: 'flag' }
    ]);
    expect(indexes).toEqual([{ name: 'orders_status_idx' }]);
  }, 60_000);

  it('a read-only profile is refused before a review', async () => {
    const connectionId = await profile('read-only');
    const error = await rejection(
      app.caller.providerActions.prepareDesign({
        connectionId,
        design: { action: 'analyze', target: { providerId: 'sqlite', table: 'customers' } }
      })
    );
    expect(error.message).toBe(DESIGN_READ_ONLY_TEXT);
  }, 60_000);
});
