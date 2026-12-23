import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GrantPurpose } from '@sidecar/platform/dialogGrants';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * The export and import routes take a dialog grant, not a path. Each refuses an unknown grant, a
 * grant of another purpose and a used write grant with BAD_REQUEST, before any operation, worker,
 * file or directory access, so a refused export creates no file.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const PLAIN = `mongodb://127.0.0.1:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'granted_routes';

let app: TestApp;
let profile: string;
let workDir: string;
let tabId: string;

beforeAll(async () => {
  setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
  if (!UP) return;
  const client = new MongoClient(PLAIN);
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('orders')
    .insertMany([{ n: 1 }, { n: 2 }]);
  await client.close();
});
afterAll(async () => {
  if (!UP) return;
  const client = new MongoClient(PLAIN);
  await client.db(DB).dropDatabase();
  await client.db(`${DB}_back`).dropDatabase();
  await client.close();
});
beforeEach(async () => {
  app = await createTestApp(`granted-routes-${Math.random().toString(36).slice(2, 8)}`);
  profile = (await app.runtime.profileService.create({ name: 'Plain', uri: PLAIN })).profile.id;
  workDir = mkdtempSync(join(tmpdir(), 'granted-routes-'));
  tabId = (
    await app.caller.tab.addQuery({
      connectionId: profile,
      dbName: DB,
      code: "db.collection('orders').find()",
      title: 'granted',
      panelId: app.defaultPanelId
    })
  ).id;
});
afterEach(async () => {
  await app.cleanup();
  rmSync(workDir, { recursive: true, force: true });
});

const at = () => ({ connectionId: profile, dbName: DB, collectionName: 'orders' });
const DATA = [{ n: 1 }] as never;
/** An export of loaded rows names its source: the profiler's, of this connection. */
const source = () => ({ kind: 'profiler' as const, connectionId: profile });

/** Each route with the purpose its grant must have, the path it would touch, and a call. */
function routes(): {
  name: string;
  purpose: GrantPurpose;
  path: string;
  call: (grant: string) => Promise<unknown>;
}[] {
  const file = (name: string) => join(workDir, name);
  return [
    {
      name: 'export.exportToCSV',
      purpose: 'write',
      path: file('a.csv'),
      call: (grant) => app.caller.export.exportToCSV({ ...at(), grant, operationId: 'csv' })
    },
    {
      name: 'export.exportToJSON',
      purpose: 'write',
      path: file('a.json'),
      call: (grant) => app.caller.export.exportToJSON({ ...at(), grant, operationId: 'json' })
    },
    {
      name: 'export.exportToExcel',
      purpose: 'write',
      path: file('a.xlsx'),
      call: (grant) => app.caller.export.exportToExcel({ ...at(), grant, operationId: 'xlsx' })
    },
    {
      name: 'export.exportQueryResultToJSON',
      purpose: 'write',
      path: file('r.json'),
      call: (grant) =>
        app.caller.export.exportQueryResultToJSON({ source: source(), data: DATA, grant })
    },
    {
      name: 'export.exportQueryResultToCSV',
      purpose: 'write',
      path: file('r.csv'),
      call: (grant) =>
        app.caller.export.exportQueryResultToCSV({ source: source(), data: DATA, grant })
    },
    {
      name: 'export.exportQueryResultToExcel',
      purpose: 'write',
      path: file('r.xlsx'),
      call: (grant) =>
        app.caller.export.exportQueryResultToExcel({ source: source(), data: DATA, grant })
    },
    {
      name: 'export.exportQuery',
      purpose: 'write',
      path: file('q.json'),
      call: (grant) =>
        app.caller.export.exportQuery({ tabId, format: 'json', grant, operationId: 'query' })
    },
    {
      name: 'import.importFromJSON',
      purpose: 'read',
      path: file('in.json'),
      call: (grant) => app.caller.import.importFromJSON({ ...at(), grant, operationId: 'in-json' })
    },
    {
      name: 'import.importFromCSV',
      purpose: 'read',
      path: file('in.csv'),
      call: (grant) => app.caller.import.importFromCSV({ ...at(), grant, operationId: 'in-csv' })
    },
    {
      name: 'import.importFromExcel',
      purpose: 'read',
      path: file('in.xlsx'),
      call: (grant) => app.caller.import.importFromExcel({ ...at(), grant, operationId: 'in-xlsx' })
    },
    {
      name: 'import.scanDirectory',
      purpose: 'directory',
      path: workDir,
      call: (grant) => app.caller.import.scanDirectory({ grant, format: 'json' })
    },
    {
      name: 'import.importDatabase',
      purpose: 'directory',
      path: workDir,
      call: (grant) =>
        app.caller.import.importDatabase({
          connectionId: profile,
          dbName: `${DB}_back`,
          grant,
          operationId: 'in-db',
          format: 'json'
        })
    },
    {
      name: 'connectionTree.exportDatabase',
      purpose: 'directory',
      path: join(workDir, 'out'),
      call: (grant) =>
        app.caller.connectionTree.exportDatabase({
          connectionId: profile,
          dbName: DB,
          grant,
          operationId: 'out-db',
          format: 'json'
        })
    }
  ];
}

async function refusal(call: Promise<unknown>) {
  const error = (await rejection(call)) as { code?: string; message?: string };
  return [error.code, error.message];
}

describe.skipIf(!UP)('the export and import routes take a grant', () => {
  it('there are 13 of them', () => {
    expect(routes()).toHaveLength(13);
  });

  it('each refuses an unknown grant before any operation or file', async () => {
    const answers = [];
    for (const route of routes())
      answers.push([route.name, ...(await refusal(route.call('made-up')))]);
    expect(answers).toEqual(
      routes().map((route) => [route.name, 'BAD_REQUEST', 'The file grant is not known'])
    );
    expect(app.operationsModel.getAll()).toEqual([]);
    for (const route of routes().filter((r) => r.purpose === 'write')) {
      expect([route.name, existsSync(route.path)]).toEqual([route.name, false]);
    }
  });

  it('each refuses a grant of another purpose, and the refusal does not use the grant', async () => {
    const answers = [];
    const expected = [];
    for (const route of routes()) {
      // Both purposes the route must not accept.
      for (const other of (['read', 'write', 'directory'] as const).filter(
        (purpose) => purpose !== route.purpose
      )) {
        const grant = app.grant(route.path, other);
        answers.push([route.name, other, ...(await refusal(route.call(grant)))]);
        expected.push([route.name, other, 'BAD_REQUEST', 'The file grant is for another purpose']);
        // The grant still redeems for its own purpose.
        expect(app.dialogGrants.redeem(grant, other)).toBe(route.path);
      }
    }
    expect(answers).toEqual(expected);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('each refuses its own path sent as a grant, and touches no file or directory', async () => {
    // The spies see the routes' named imports too. A call counts when its first argument is a
    // path under `workDir`: the sidecar's own store and logs are elsewhere.
    const spies = [
      ...(
        [
          'readdir',
          'stat',
          'lstat',
          'readFile',
          'writeFile',
          'unlink',
          'mkdir',
          'open',
          'rm',
          'access'
        ] as const
      ).map((name) => spyOn(fsp, name)),
      ...(
        [
          'createReadStream',
          'createWriteStream',
          'readdirSync',
          'statSync',
          'existsSync',
          'mkdirSync',
          'readFileSync',
          'writeFileSync',
          'openSync'
        ] as const
      ).map((name) => spyOn(fs, name))
    ];
    const answers = [];
    let touched: string[];
    try {
      for (const route of routes())
        answers.push([route.name, ...(await refusal(route.call(route.path)))]);
    } finally {
      touched = spies.flatMap((spy) =>
        spy.mock.calls
          .map((call) => String((call as unknown[])[0]))
          .filter((path) => path.startsWith(workDir))
      );
      for (const spy of spies) spy.mockRestore();
    }
    expect(answers).toEqual(
      routes().map((route) => [route.name, 'BAD_REQUEST', 'The file grant is not known'])
    );
    expect(touched).toEqual([]);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a refusal before the redeem leaves a valid write grant unused', async () => {
    const path = join(workDir, 'kept.out');
    const missing = { connectionId: 'no-such-profile', dbName: DB, collectionName: 'orders' };
    const tab = (
      await app.caller.tab.addQuery({
        connectionId: profile,
        dbName: DB,
        code: "db.collection('orders').find()",
        title: 'review',
        panelId: app.defaultPanelId
      })
    ).id;
    const refusals: [string, (grant: string) => Promise<unknown>][] = [
      [
        'csv, no profile',
        (grant) => app.caller.export.exportToCSV({ ...missing, grant, operationId: 'k1' })
      ],
      [
        'json, no profile',
        (grant) => app.caller.export.exportToJSON({ ...missing, grant, operationId: 'k2' })
      ],
      [
        'excel, no profile',
        (grant) => app.caller.export.exportToExcel({ ...missing, grant, operationId: 'k3' })
      ],
      [
        'query, no tab',
        (grant) =>
          app.caller.export.exportQuery({
            tabId: 'no-such-tab',
            format: 'json',
            grant,
            operationId: 'k4'
          })
      ],
      [
        'query, under review',
        (grant) =>
          app.caller.export.exportQuery({ tabId: tab, format: 'json', grant, operationId: 'k5' })
      ]
    ];
    const pending = spyOn(app.runtime.approvalBroker, 'findByTabId').mockImplementation(
      (tabId: string) => (tabId === tab ? ({ status: 'pending' } as never) : undefined)
    );
    const kept = [];
    try {
      for (const [name, call] of refusals) {
        const grant = app.grant(path, 'write');
        const [code] = await refusal(call(grant));
        kept.push([name, code !== undefined, app.dialogGrants.redeem(grant, 'write')]);
      }
    } finally {
      pending.mockRestore();
    }
    expect(kept).toEqual(refusals.map(([name]) => [name, true, path]));
    expect(existsSync(path)).toBe(false);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a write grant runs one export, and a second call with it is refused before any file', async () => {
    const path = join(workDir, 'once.json');
    const grant = app.grant(path, 'write');
    await app.caller.export.exportQueryResultToJSON({ source: source(), data: DATA, grant });
    expect(existsSync(path)).toBe(true);
    rmSync(path);
    expect(
      await refusal(
        app.caller.export.exportQueryResultToJSON({ source: source(), data: DATA, grant })
      )
    ).toEqual(['BAD_REQUEST', 'The file grant was used']);
    expect(existsSync(path)).toBe(false);
  });

  it('a grant of another session is unknown', async () => {
    const other = await createTestApp(
      `granted-routes-other-${Math.random().toString(36).slice(2, 8)}`
    );
    try {
      const grant = other.grant(join(workDir, 'x.json'), 'write');
      expect(
        await refusal(
          app.caller.export.exportQueryResultToJSON({ source: source(), data: DATA, grant })
        )
      ).toEqual(['BAD_REQUEST', 'The file grant is not known']);
    } finally {
      await other.cleanup();
    }
  });

  it('one directory grant serves the scan and the import, and a read grant serves a retry', async () => {
    writeFileSync(join(workDir, 'orders.json'), '[{"n":1},{"n":2}]');
    const directory = app.grant(workDir, 'directory');
    const scan = await app.caller.import.scanDirectory({ grant: directory, format: 'json' });
    expect(scan).toEqual({ count: 1, files: ['orders.json'] });
    await app.caller.import.importDatabase({
      connectionId: profile,
      dbName: `${DB}_back`,
      grant: directory,
      operationId: 'dir-import',
      format: 'json'
    });
    const read = app.grant(join(workDir, 'orders.json'), 'read');
    await app.caller.import.importFromJSON({ ...at(), grant: read, operationId: 'r1' });
    await app.caller.import.importFromJSON({ ...at(), grant: read, operationId: 'r2' });
    expect(
      app.operationsModel
        .getAll()
        .map((op) => op.id)
        .sort()
    ).toEqual(['dir-import', 'r1', 'r2'].sort());
  });
});
