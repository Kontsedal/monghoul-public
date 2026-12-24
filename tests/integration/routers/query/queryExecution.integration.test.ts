import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { subscribe } from '@sidecar/platform/eventBus';
import { endScriptWorkers } from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { providerErrorCode } from '@sidecar/trpc';
import { readSessionResult } from '@sidecar/workspace/tabs/sessionResults';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { Decimal128, Long, MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_query_execution_test';

/**
 * The query engine: `tab.execute`, `tab.executePreview` and `tab.executeGenerated`, all three
 * landing in `ExecutionService`. This is the path every query a user types goes down — the VM
 * sandbox build, the write-protection gate, the result cap, the auto-explain re-run, the log
 * capture and the operation-log write — and it runs against a real server here, because almost
 * none of those behaviours are observable against a stubbed driver.
 *
 * `tab.execute` persists to the tab rather than returning anything, so the assertions read the
 * tab back; `executePreview` / `executeGenerated` return their result inline.
 */
describe('query execution', () => {
  let app: TestApp;
  let client: MongoClient;
  let connectionId: string;
  let protectedConnectionId: string;
  let noDocsConnectionId: string;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});

    // 12 documents, half of them `even` — small enough to assert on exactly.
    await client
      .db(DB)
      .collection('items')
      .insertMany(
        Array.from({ length: 12 }, (_, i) => ({ n: i, tag: i % 2 ? 'odd' : 'even' })) as never[]
      );
    // 250 documents, to push past the 200-document preview cap.
    await client
      .db(DB)
      .collection('many')
      .insertMany(Array.from({ length: 250 }, (_, i) => ({ n: i })) as never[]);

    app = await createTestApp('query-execution');
    connectionId = seedConnection(app, { name: 'exec-conn', uri: URI });
    protectedConnectionId = seedConnection(app, {
      name: 'exec-conn-protected',
      uri: URI,
      writeProtection: { enabled: true }
    });
    noDocsConnectionId = seedConnection(app, {
      name: 'exec-conn-no-docs',
      uri: URI,
      storeResultDocs: 'off'
    });
  });

  afterAll(async () => {
    await app?.cleanup();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
  });

  let counter = 0;

  /** Create a query tab, run it, and hand back the tab as it stands afterwards. */
  async function runTab(
    code: string,
    options: {
      connectionId?: string;
      resultLimit?: number;
      bypassWriteProtection?: boolean;
      readPreference?: string;
    } = {}
  ) {
    counter += 1;
    const tab = await app.caller.tab.addQuery({
      connectionId: options.connectionId ?? connectionId,
      dbName: DB,
      code,
      title: `q-${counter}`,
      panelId: app.defaultPanelId
    });

    const operationId = `op-exec-${counter}`;
    // The user's confirm, as the toolbar sends it: the digest of what it showed.
    const confirmedWrite = options.bypassWriteProtection
      ? {
          digest: await writeConfirmationDigest({
            connectionId: options.connectionId ?? connectionId,
            configRevision: 1,
            database: DB,
            code
          })
        }
      : undefined;
    await app.caller.tab.execute({
      id: tab.id,
      operationId,
      resultLimit: options.resultLimit,
      ...(confirmedWrite ? { confirmedWrite } : {})
    });

    const after = (await app.caller.tab.get({ id: tab.id })) as {
      result?: {
        value?: unknown;
        error?: string;
        collectionName?: string;
        executedAt?: string;
        executionTimeMs?: number;
        connectionTimeMs?: number;
        hasMore?: boolean;
        resultLimit?: number;
        explainStats?: Record<string, unknown>;
        logs?: Array<{ level: string; message: string }>;
      };
    };
    return { tabId: tab.id, operationId, result: after.result ?? {} };
  }

  const docs = (result: { value?: unknown }) => (result.value ?? []) as Array<Record<string, any>>;

  // Which reads carry the result, and which do not

  describe('the reads that do NOT carry a result', () => {
    /**
     * The claim `TabWithoutResult` exists to make checkable, asserted at RUNTIME because the type
     * alone cannot be: an object missing an OPTIONAL property is assignable to a type that declares
     * it, which is exactly how both these reads claimed `Tab` for months while never answering one.
     *
     * `tab.get` loads the relation. `workspace.get` builds its tabs from
     * `rowToTab` with no `with: { result: true }`, so a tab whose query HAS run still comes back
     * with `result: undefined`. Executing first is what makes this an assertion about the reads
     * rather than a restatement of an empty fixture — `runTab` asserts `tab.get` answers with a
     * result, which is what makes the read below mean something.
     */
    it('workspace.get omits a result that tab.get answers with', async () => {
      const { tabId, result } = await runTab('db.collection("items").find()');
      expect(docs(result).length).toBeGreaterThan(0);

      // The VALUE, not the key. `rowToTab` always writes `result: row.result?.result ?? undefined`,
      // so in-process the key is present and holds `undefined`; over the wire superjson would drop
      // it entirely. Asserting `'result' in tab` therefore measures the transport, not the read —
      // which is worth knowing, because these integration tests use the direct caller and the
      // renderer does not.
      const ws = await app.caller.workspace.get();
      expect(ws.tabs[tabId]).toBeDefined();
      expect((ws.tabs[tabId] as { result?: unknown }).result).toBeUndefined();
    });
  });

  // tab.execute — the happy path

  describe('tab.execute', () => {
    it('runs a find and stores the matching documents on the tab', async () => {
      const { result } = await runTab("db.collection('items').find({ tag: 'even' })");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
      expect(docs(result).map((d) => d['n'])).toEqual([0, 2, 4, 6, 8, 10]);
    });

    it('reports the collection it touched, so the result panel can label itself', async () => {
      const { result } = await runTab("db.collection('items').find()");
      expect(result.collectionName).toBe('items');
    });

    it('records when it ran and how long it took', async () => {
      const { result } = await runTab("db.collection('items').find()");

      expect(Date.parse(result.executedAt!)).toBeGreaterThan(0);
      expect(result.executionTimeMs).toBeGreaterThanOrEqual(0);
      expect(result.connectionTimeMs).toBeGreaterThanOrEqual(0);
    });

    it('materializes an aggregation', async () => {
      const { result } = await runTab(
        "db.collection('items').aggregate([{ $match: { tag: 'odd' } }, { $count: 'total' }])"
      );

      expect(docs(result)).toEqual([{ total: 6 }]);
    });

    it('returns a non-cursor value as-is', async () => {
      const { result } = await runTab("db.collection('items').countDocuments()");
      expect(result.value).toBe(12);
    });

    it('supports a `return` statement instead of a bare expression', async () => {
      const { result } = await runTab(
        "const c = await db.collection('items').countDocuments();\nreturn c * 2"
      );
      expect(result.value).toBe(24);
    });

    it('serializes BSON as Extended JSON, so an ObjectId survives the trip', async () => {
      const { result } = await runTab("db.collection('items').find().toArray()");
      expect(docs(result)[0]!['_id']).toHaveProperty('$oid');
    });
  });

  // The result cap

  describe('result cap', () => {
    it('truncates at the requested limit and flags that there is more', async () => {
      const { result } = await runTab("db.collection('items').find()", { resultLimit: 5 });

      expect(docs(result)).toHaveLength(5);
      expect(result.hasMore).toBe(true);
      expect(result.resultLimit).toBe(5);
    });

    it('reports hasMore false when the whole result fits', async () => {
      const { result } = await runTab("db.collection('items').find()", { resultLimit: 100 });

      expect(docs(result)).toHaveLength(12);
      expect(result.hasMore).toBe(false);
    });

    it('reports hasMore false when the count lands exactly on the cap', async () => {
      const { result } = await runTab("db.collection('items').find()", { resultLimit: 12 });

      expect(docs(result)).toHaveLength(12);
      expect(result.hasMore).toBe(false);
    });

    it('steps aside when the user wrote their own .limit()', async () => {
      const { result } = await runTab("db.collection('items').find().limit(3)", {
        resultLimit: 100
      });

      // The user's limit wins, and the cap does not claim there is more beyond it.
      expect(docs(result)).toHaveLength(3);
      expect(result.hasMore).toBe(false);
    });

    it('steps aside for an aggregation $limit stage too', async () => {
      const { result } = await runTab("db.collection('items').aggregate([{ $limit: 4 }])", {
        resultLimit: 100
      });
      expect(docs(result)).toHaveLength(4);
    });
  });

  // Auto-explain

  describe('auto-explain', () => {
    it('collects plan stats for a find without being asked', async () => {
      const { result } = await runTab("db.collection('items').find({ tag: 'even' })");

      expect(result.explainStats).toBeDefined();
      expect(result.explainStats!['planSummary']).toBe('COLLSCAN');
      expect(result.explainStats!['nReturned']).toBe(6);
      expect(result.explainStats!['docsExamined']).toBe(12);
    });

    it('skips its re-run when the user already called .explain()', async () => {
      const { result } = await runTab("db.collection('items').find().explain()");

      // The explain output IS the result here; there is no second set of stats beside it.
      expect(result.explainStats).toBeUndefined();
      expect(result.value).toBeDefined();
    });

    it('does not attach stats to a plain value', async () => {
      const { result } = await runTab("db.collection('items').countDocuments()");
      expect(result.explainStats).toBeUndefined();
    });

    /**
     * The guard that matters most: auto-explain RE-RUNS the user's code, so a pipeline that
     * writes would write twice. `$out` replaces its target, so a double run is invisible in the
     * output — count the runs by their effect on a collection that is dropped and rebuilt.
     */
    it('never re-runs a pipeline with $out', async () => {
      await client
        .db(DB)
        .collection('out_target')
        .drop()
        .catch(() => {});

      const { result } = await runTab(
        "db.collection('items').aggregate([{ $match: { tag: 'even' } }, { $out: 'out_target' }])",
        { bypassWriteProtection: true }
      );

      expect(result.error).toBeUndefined();
      expect(result.explainStats).toBeUndefined();
      expect(await client.db(DB).collection('out_target').countDocuments()).toBe(6);
    });
  });

  // Captured console output

  describe('log capture', () => {
    it('surfaces console.log from inside the query', async () => {
      const { result } = await runTab(
        "console.log('hello', 42);\nreturn db.collection('items').countDocuments()"
      );

      expect(result.logs).toBeDefined();
      expect(result.logs!.some((l) => l.level === 'log' && l.message.includes('hello'))).toBe(true);
    });

    it('records the level, so warnings and errors read differently', async () => {
      const { result } = await runTab(
        "console.warn('careful');\nconsole.error('broken');\nreturn 1"
      );

      const levels = (result.logs ?? []).map((l) => l.level);
      expect(levels).toContain('warn');
      expect(levels).toContain('error');
    });

    it('captures print and printjson, the shell spellings', async () => {
      const { result } = await runTab("print('shell');\nprintjson({ a: 1 });\nreturn 1");

      const messages = (result.logs ?? []).map((l) => l.message).join('\n');
      expect(messages).toContain('shell');
      expect(messages).toContain('"a": 1');
    });

    it('leaves logs unset when the query printed nothing', async () => {
      const { result } = await runTab("db.collection('items').countDocuments()");
      expect(result.logs).toBeUndefined();
    });

    it('keeps the output captured before a failure', async () => {
      const { result } = await runTab(
        "console.log('got this far');\nreturn db.collection('items').aggregate([{ $thenDied: {} }]).toArray()"
      );

      expect(result.error).toContain('$thenDied');
      expect(result.logs!.some((l) => l.message.includes('got this far'))).toBe(true);
    });
  });

  // Failures

  describe('failures', () => {
    it('stores a runtime error on the tab instead of throwing to the caller', async () => {
      const { result } = await runTab("db.collection('items').notAMethod()");

      expect(result.error).toContain('notAMethod');
      expect(result.value).toBeUndefined();
    });

    it('reports a syntax error in the user code', async () => {
      const { result } = await runTab("db.collection('items').find({");
      expect(result.error).toMatch(/Unexpected|Expected|SyntaxError/);
    });

    it('surfaces a server-side error, like a bad aggregation stage', async () => {
      const { result } = await runTab("db.collection('items').aggregate([{ $notAStage: {} }])");

      expect(result.error).toContain('$notAStage');
    });

    it('a run that ends after its timeout fails with the timeout text, not a success', async () => {
      // The loop runs after an await, where the VM's own timeout no longer applies and the
      // deadline timer cannot fire. The kernel's check after settlement is what reports it.
      const slowId = seedConnection(app, {
        name: 'exec-conn-short-timeout',
        uri: URI,
        timeout: 300
      });
      const { result } = await runTab(
        'await null; const t = Date.now(); while (Date.now() - t < 600) {} 1',
        { connectionId: slowId }
      );
      expect(result.value).toBeUndefined();
      expect(result.error).toContain('timed out after');
    });

    it('a connect failure settles the run as failed, with a log row', async () => {
      const deadId = seedConnection(app, {
        name: 'exec-conn-refused',
        uri: 'mongodb://127.0.0.1:1',
        timeout: 1000
      });
      const { result, operationId } = await runTab("db.collection('items').find()", {
        connectionId: deadId
      });
      // The cause: the port refuses. The driver retries it until its server selection timeout,
      // which is the run's own limit, so the run's deadline comes first and must not hide it.
      expect(result.error).toContain('ECONNREFUSED');
      expect(result.error).not.toContain('Timeout Duration');
      const operation = app.mcpModels.operationsModel.operations.get(operationId);
      expect(operation?.taskInfo.status).toBe('failed');
      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['query'],
        states: ['error'],
        connectionId: deadId
      });
      expect(logs).toHaveLength(1);
    });

    it('a write followed by an error still marks the written collection as changed', async () => {
      // The run wrote before it failed, so the stored schema may be out of date. The
      // report comes from the kernel's observations, which a failure keeps.
      const schemaStore = app.mcpModels.catalogModel.schemaStore;
      const marked: Array<{ dbName: string; collectionName: string }> = [];
      const original = schemaStore.markChanged.bind(schemaStore);
      schemaStore.markChanged = async (ref) => {
        marked.push({ dbName: ref.dbName, collectionName: ref.collectionName });
        return original(ref);
      };
      try {
        const { result } = await runTab(
          "await db.collection('written_then_failed').insertOne({ a: 1 }); throw new Error('after the write')"
        );
        expect(result.error).toContain('after the write');
        expect(marked).toContainEqual({ dbName: DB, collectionName: 'written_then_failed' });
      } finally {
        schemaStore.markChanged = original;
      }
    });

    it('a log row that cannot end changes no outcome: the run completes, once', async () => {
      // The run ends its log row after it publishes the tab result. A log store that fails
      // there is logged; the operation and the result stand.
      const finish = spyOn(app.mcpModels.operationLogsModel.owner, 'finish').mockRejectedValue(
        new Error('log store unavailable')
      );
      try {
        const { operationId, result } = await runTab("db.collection('items').find({ n: 1 })");
        const operation = app.mcpModels.operationsModel.operations.get(operationId);
        expect(finish).toHaveBeenCalled();
        expect(result.error).toBeUndefined();
        expect(operation?.taskInfo.status).toBe('completed');
      } finally {
        finish.mockRestore();
      }
    });
  });

  // Operation logs

  describe('operation logs', () => {
    it('records a successful query with its document count', async () => {
      // The marker is a BLOCK comment so it survives the wrap (see the known-gaps section) and
      // picks out this run's log entry rather than any other case's `tag: 'odd'` query.
      await runTab("db.collection('items').find({ tag: 'odd' }) /* success-log-marker */");

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['query'],
        states: ['success'],
        connectionId
      });
      const entry = logs.find((l) => l.requestPreview?.includes('success-log-marker'));

      expect(entry).toBeDefined();
      expect(targetOf(entry!)).toMatchObject({ database: DB, collection: 'items' });
      expect(entry!.counts).toMatchObject({ returned: '6' });
    });

    it('records a failed query with the error and no result metadata', async () => {
      await runTab("db.collection('items').aggregate([{ $brokenStageMarker: {} }])");

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['query'],
        states: ['error'],
        connectionId
      });
      const entry = logs.find((l) => l.requestPreview?.includes('$brokenStageMarker'));

      expect(entry).toBeDefined();
      expect(entry!.error).toBeTruthy();
    });
  });

  // Write protection

  /**
   * Activating a query tab warms its connection in the background, so the first query does not
   * pay connection setup on top of its own latency (`warmTabConnection` in `mongodbTabs.ts`). The
   * unreachable-host and no-connection halves are pinned in `tabs.integration.test.ts`, which needs no
   * server; this is the half that needs one — that the warm actually pools a client.
   */
  /**
   * Every execution path builds its sandbox from one function (`buildQuerySandbox`). A library
   * added to only some paths fails as "this works in a query tab but not in the aggregation
   * builder", which reads as a bug in the feature rather than in the assembly.
   *
   * The unit suite pins the exact key set; this pins that the three paths a user can reach agree,
   * against a real server and through the real routers.
   */
  describe('the sandbox is the same on every execution path', () => {
    // One expression touching a library, a dayjs plugin, a shell constructor and a BSON type.
    const PROBE =
      "return { lib: _.sum([1, 2, 3]), tz: typeof dayjs.utc, oid: id().constructor.name, dec: NumberDecimal('1.5').toString(), zod: z.string().safeParse('x').success }";

    it('tab.execute sees them', async () => {
      const { result } = await runTab(PROBE);
      expect(result.error).toBeUndefined();
      expect(result.value).toEqual({
        lib: 6,
        tz: 'function',
        oid: 'ObjectId',
        dec: '1.5',
        zod: true
      });
    });

    it('tab.executePreview sees them', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: PROBE
      });
      expect(result.success).toBe(true);
      expect(result.result).toEqual({
        lib: 6,
        tz: 'function',
        oid: 'ObjectId',
        dec: '1.5',
        zod: true
      });
    });

    it('tab.executeGenerated sees them', async () => {
      const result = await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        code: PROBE
      });
      expect(result.success).toBe(true);
      expect(result.result).toEqual({
        lib: 6,
        tz: 'function',
        oid: 'ObjectId',
        dec: '1.5',
        zod: true
      });
    });
  });

  describe('connection warming on tab activation', () => {
    it('pools the connection when a query tab is activated', async () => {
      const pool = app.runtime.connectionPool;
      await pool.close(connectionId);
      expect(pool.has(connectionId)).toBe(false);

      counter += 1;
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()",
        title: `warm-${counter}`,
        panelId: app.defaultPanelId
      });

      await app.caller.tab.activate({ id: tab.id });

      // Fire-and-forget, so the procedure returns before the connect lands.
      const deadline = Date.now() + 10_000;
      while (!pool.has(connectionId) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(pool.has(connectionId)).toBe(true);
    });

    it('leaves a markdown tab alone — nothing to warm', async () => {
      const pool = app.runtime.connectionPool;
      await pool.close(connectionId);

      const tab = await app.caller.tab.addMarkdown({
        content: 'notes',
        title: 'warm-md',
        panelId: app.defaultPanelId
      });
      await app.caller.tab.activate({ id: tab.id });

      // A short grace period: the assertion is that nothing was STARTED, so it has to outlast
      // the moment a warm would have been kicked off.
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(pool.has(connectionId)).toBe(false);
    });
  });

  describe('a result that cannot be saved', () => {
    /** Runs `code` in a new tab while the tab's result store throws; answers what the run says. */
    async function runWithStoreDown(code: string, operationId: string) {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code,
        title: operationId,
        panelId: app.defaultPanelId
      });
      const workspace = app.mcpModels.workspaceModel;
      const setTabResult = workspace.setTabResult;
      workspace.setTabResult = async () => {
        throw new Error('result store down');
      };
      try {
        await app.caller.tab.execute({ id: tab.id, operationId });
      } finally {
        workspace.setTabResult = setTabResult;
      }
      const operation = app.mcpModels.operationsModel.getAll().find((op) => op.id === operationId);
      const logs = await app.caller.operationLogs.listActivities({
        filter: { categories: ['query'], mode: 'all' },
        pageSize: 200
      });
      const row = logs.rows.find((entry) => entry.operationId === operationId);
      return { operation: operation?.status, log: row?.state };
    }

    it('keeps a run that wrote a success, as a SQL write does', async () => {
      const marker = `saved-${Date.now()}`;
      const said = await runWithStoreDown(
        `await db.unsaved.insertOne({ marker: '${marker}' })`,
        'op-store-down-write'
      );
      expect(await client.db(DB).collection('unsaved').countDocuments({ marker })).toBe(1);
      expect(said).toEqual({ operation: 'completed', log: 'success' });
    });

    it('keeps a write sent as a raw command a success too', async () => {
      const marker = `raw-${Date.now()}`;
      const said = await runWithStoreDown(
        `await db.command({ insert: 'unsaved', documents: [{ marker: '${marker}' }] })`,
        'op-store-down-command'
      );
      expect(await client.db(DB).collection('unsaved').countDocuments({ marker })).toBe(1);
      expect(said).toEqual({ operation: 'completed', log: 'success' });
    });

    it('fails a read whose result cannot be saved', async () => {
      const said = await runWithStoreDown('db.items.find()', 'op-store-down-read');
      expect(said).toEqual({ operation: 'failed', log: 'error' });
    });
  });

  describe('a raw command and Stop', () => {
    /** The server operations still running under `tag`, killed by their own ids. */
    async function leftOnServer(tag: string): Promise<number> {
      const { inprog } = (await client
        .db('admin')
        .command({ currentOp: 1, 'command.comment': tag })) as { inprog: { opid: unknown }[] };
      for (const op of inprog) await client.db('admin').command({ killOp: 1, op: op.opid });
      return inprog.length;
    }

    it('ends a slow db.command on Stop, on the client and on the server', async () => {
      const tag = `stop-raw-command-${Date.now()}`;
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: `await db.command({ find: 'items', filter: { $where: 'sleep(150) || true' }, comment: '${tag}' })`,
        title: 'stop a raw command',
        panelId: app.defaultPanelId
      });
      const started = Date.now();
      const running = app.caller.tab.execute({ id: tab.id, operationId: `op-${tag}` });
      await Bun.sleep(300);
      await app.caller.operations.cancelTask({ operationId: `op-${tag}` });
      await running.catch(() => {});
      const elapsed = Date.now() - started;
      // Twelve documents at 150 ms each run for 1.8 s; a Stop that reaches the command ends sooner.
      // The server ends it after the sleep it is in, so it has until the same moment.
      let left = await leftOnServer(tag);
      while (left > 0 && Date.now() - started < 1200) {
        await Bun.sleep(25);
        left = await leftOnServer(tag);
      }
      expect({ elapsed: elapsed < 1200, left }).toEqual({ elapsed: true, left: 0 });
    });

    /** Runs `code` in a new tab, stops it after `afterMs`, and answers what the run says. */
    async function stopAfter(code: string, operationId: string, afterMs: number) {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code,
        title: operationId,
        panelId: app.defaultPanelId
      });
      const running = app.caller.tab.execute({ id: tab.id, operationId });
      await Bun.sleep(afterMs);
      await app.caller.operations.cancelTask({ operationId });
      await running.catch(() => {});
      const after = (await app.caller.tab.get({ id: tab.id })) as {
        result?: { error?: string; outcome?: string };
      };
      const logs = await app.caller.operationLogs.listActivities({
        filter: { categories: ['query'], mode: 'all' },
        pageSize: 200
      });
      const row = logs.rows.find((entry) => entry.operationId === operationId);
      return { error: after.result?.error, log: row?.state, outcome: after.result?.outcome };
    }

    for (const [label, write] of [
      ['a raw-command insert', `db.command({ insert: 'stopped_writes', documents: [{ n: 1 }] })`],
      ['a drop', `db.command({ drop: 'stopped_writes_drop' }).catch(() => {})`],
      ['a createIndex', `db.stopped_writes.createIndex({ n: 1 })`]
    ] as const) {
      it(`says a run stopped after ${label} may have saved changes`, async () => {
        const tag = `stop-after-write-${Date.now()}`;
        const said = await stopAfter(
          `await ${write};
           await db.command({ find: 'items', filter: { $where: 'sleep(150) || true' }, comment: '${tag}' })`,
          `op-${tag}`,
          400
        );
        await leftOnServer(tag);
        expect(said).toEqual({
          error: expect.stringContaining('Check the database before you run it again'),
          log: 'unknown',
          outcome: 'unknown'
        });
      });
    }

    it('still says cancelled for a stopped run that only read', async () => {
      const tag = `stop-read-${Date.now()}`;
      const said = await stopAfter(
        `await db.command({ find: 'items', filter: { $where: 'sleep(150) || true' }, comment: '${tag}' })`,
        `op-${tag}`,
        300
      );
      await leftOnServer(tag);
      expect(said.log).toBe('cancelled');
    });

    it('keeps the success of a run whose write finished when the stop cut only its result read', async () => {
      const tag = `stop-after-done-${Date.now()}`;
      const said = await stopAfter(
        `await db.command({ insert: 'stopped_writes_done', documents: [{ n: 1 }] });
         return db.items.find({ $where: 'sleep(150) || true' }, { comment: '${tag}' })`,
        `op-${tag}`,
        400
      );
      await leftOnServer(tag);
      expect(said).toEqual({ error: undefined, log: 'success', outcome: undefined });
    });

    it('refuses a newer run of the tab once the running script sent a write', async () => {
      const tag = `write-then-newer-${Date.now()}`;
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: `await db.command({ insert: 'superseded_writes', documents: [{ tag: '${tag}' }] });
           await db.command({ find: 'items', filter: { $where: 'sleep(60) || true' }, comment: '${tag}' })`,
        title: 'write, then read',
        panelId: app.defaultPanelId
      });
      const older = app.caller.tab.execute({ id: tab.id, operationId: `op-${tag}-older` });
      await Bun.sleep(300);
      const newer = await app.caller.tab
        .execute({ id: tab.id, operationId: `op-${tag}-newer` })
        .then(
          () => 'ran',
          (error: Error) => error.message
        );
      await older;
      const logs = await app.caller.operationLogs.listActivities({
        filter: { categories: ['query'], mode: 'all' },
        pageSize: 200
      });
      const state = logs.rows.find((row) => row.operationId === `op-${tag}-older`)?.state;
      expect({ newer, state }).toEqual({
        newer: expect.stringContaining('write'),
        state: 'success'
      });
      expect(await client.db(DB).collection('superseded_writes').countDocuments({ tag })).toBe(1);
      expect(await leftOnServer(tag)).toBe(0);
    });

    describe('a script that loops after its first await', () => {
      // A run a failed fix leaves spinning must not outlive its case.
      afterEach(async () => {
        await endScriptWorkers();
      });

      /** Whether `run` settled within `ms`; a run that never settles fails the case, not the suite. */
      const settlesWithin = async (run: Promise<unknown>, ms: number): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        });
        const settled = run.then(
          () => true as const,
          () => true as const
        );
        try {
          return await Promise.race([settled, late]);
        } finally {
          clearTimeout(timer);
        }
      };

      const SPIN = 'await db.items.findOne(); while (true) {}';
      const spinTab = async (connection = connectionId) =>
        app.caller.tab.addQuery({
          connectionId: connection,
          dbName: DB,
          code: SPIN,
          title: 'spin',
          panelId: app.defaultPanelId
        });

      it('ends on Stop, and another tab runs to its end while it spins', async () => {
        const tab = await spinTab();
        const operationId = `op-spin-stop-${Date.now()}`;
        const spinning = app.caller.tab.execute({ id: tab.id, operationId });
        await Bun.sleep(400);
        const other = await runTab('db.items.findOne({}, { projection: { _id: 1 } })');
        expect(other.result.error).toBeUndefined();
        const stoppedAt = Date.now();
        await app.caller.operations.cancelTask({ operationId });
        await spinning.catch(() => {});
        expect(Date.now() - stoppedAt).toBeLessThan(2000);
      }, 30_000);

      it('ends at the deadline', async () => {
        const quick = seedConnection(app, {
          name: `spin-deadline-${Date.now()}`,
          uri: URI,
          timeout: 1000
        });
        const tab = await spinTab(quick);
        const startedAt = Date.now();
        await app.caller.tab.execute({ id: tab.id, operationId: `op-spin-deadline-${Date.now()}` });
        const after = (await app.caller.tab.get({ id: tab.id })) as { result?: { error?: string } };
        expect(Date.now() - startedAt).toBeLessThan(5000);
        expect(after.result?.error).toContain('timed out');
      }, 30_000);

      it('ends on Stop and at the deadline when the map of its returned cursor spins', async () => {
        const code = 'db.items.find().map(() => { while (true) {} })';
        const stopped = await app.caller.tab.addQuery({
          connectionId,
          dbName: DB,
          code,
          title: 'map spins, stop',
          panelId: app.defaultPanelId
        });
        const operationId = `op-map-spin-stop-${Date.now()}`;
        const spinning = app.caller.tab.execute({ id: stopped.id, operationId });
        await Bun.sleep(400);
        await app.caller.operations.cancelTask({ operationId });
        expect(await settlesWithin(spinning, 2000)).toBe(true);

        const quick = seedConnection(app, {
          name: `map-spin-deadline-${Date.now()}`,
          uri: URI,
          timeout: 1000
        });
        const timed = await app.caller.tab.addQuery({
          connectionId: quick,
          dbName: DB,
          code,
          title: 'map spins, deadline',
          panelId: app.defaultPanelId
        });
        const running = app.caller.tab.execute({
          id: timed.id,
          operationId: `op-map-spin-dl-${Date.now()}`
        });
        expect(await settlesWithin(running, 5000)).toBe(true);
        const after = (await app.caller.tab.get({ id: timed.id })) as {
          result?: { error?: string };
        };
        expect(after.result?.error).toContain('timed out');
      }, 30_000);

      it('ends when a newer run of its tab starts', async () => {
        const tab = await spinTab();
        const older = app.caller.tab.execute({
          id: tab.id,
          operationId: `op-spin-old-${Date.now()}`
        });
        await Bun.sleep(400);
        await app.caller.tab.setCode({ id: tab.id, code: 'db.items.countDocuments()' });
        const startedAt = Date.now();
        await app.caller.tab.execute({ id: tab.id, operationId: `op-spin-new-${Date.now()}` });
        await older.catch(() => {});
        expect(Date.now() - startedAt).toBeLessThan(5000);
        const after = (await app.caller.tab.get({ id: tab.id })) as {
          result?: { value?: unknown };
        };
        expect(after.result?.value).toBe(12);
      }, 30_000);
    });

    it('waits for a raw command the script did not await', async () => {
      const tag = `unawaited-raw-command-${Date.now()}`;
      const { result } = await runTab(
        `db.command({ find: 'items', filter: { $where: 'sleep(50) || true' }, comment: '${tag}' }); 'went on'`
      );
      expect(result.error).toBeUndefined();
      expect(await leftOnServer(tag)).toBe(0);
    });
  });

  describe('write protection', () => {
    it('blocks a destructive query and leaves the data alone', async () => {
      await client
        .db(DB)
        .collection('guarded')
        .deleteMany({})
        .catch(() => {});
      await client
        .db(DB)
        .collection('guarded')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      const { result } = await runTab("db.collection('guarded').deleteMany({})", {
        connectionId: protectedConnectionId
      });

      expect(result.error).toContain('Write protection blocked');
      expect(result.error).toContain('deleteMany');
      expect(await client.db(DB).collection('guarded').countDocuments()).toBe(2);
    });

    it('sends no write that a toBSON function makes of a command or a stage', async () => {
      await client.db(DB).collection('guarded').deleteMany({});
      await client.db(DB).collection('guarded').insertOne({ n: 1 });
      // In a script's worker a function never crosses, so the command is its data, a `ping`; in
      // the sidecar's realm the guard refuses the rewrite. Either way nothing is written.
      const ping = await runTab(
        `db.command({ ping: 1, toBSON: () => ({ drop: 'guarded', $db: '${DB}' }) })`,
        { connectionId: protectedConnectionId }
      );
      expect([undefined, expect.stringContaining('Write protection blocked')]).toContainEqual(
        ping.result.error
      );
      const stage = await runTab(
        `db.items.aggregate([{ toBSON: () => ({ $out: 'rewritten' }) }]).toArray()`,
        { connectionId: protectedConnectionId }
      );
      expect(stage.result.error).toContain('Write protection blocked');
      const names = (await client.db(DB).listCollections().toArray()).map((c) => c.name);
      expect(names).toContain('guarded');
      expect(names).not.toContain('rewritten');
    });

    it('judges what the driver sends, not a value that answers differently on a second read', async () => {
      // A getter answers with a write only after the first reads; the text scan cannot see `$out`
      // spelled at run time. The driver reads a top-level key when it copies the command, and the
      // serializer reads a nested one.
      const guardedDb = `${DB}_second_read`;
      await client.db(guardedDb).dropDatabase();
      await client.db(guardedDb).collection('victim').insertOne({ n: 1 });
      const scopedId = seedConnection(app, {
        name: 'exec-conn-second-read',
        uri: URI,
        writeProtection: { enabled: true, protectedDatabases: [guardedDb] }
      });
      const out = "'$' + 'out'";
      try {
        for (const [code, connectionId] of [
          [
            `const p = []; Object.defineProperty(p, 0, { enumerable: true, get() {
               return /serializeInto/.test(new Error().stack) ? { [${out}]: 'second_read' } : { $match: {} }; } });
             await db.command({ aggregate: 'items', pipeline: p, cursor: {} })`,
            protectedConnectionId
          ],
          [
            `let reads = 0;
             const c = { mapReduce: 'items', map: 'function() { emit(1, 1); }', reduce: 'function(k, v) { return 1; }' };
             Object.defineProperty(c, 'out', { enumerable: true, get() {
               return ++reads > 2 ? { replace: 'second_read', db: '${guardedDb}' } : { inline: 1 }; } });
             await db.command(c)`,
            scopedId
          ],
          [
            `const cursor = db.items.aggregate([{ $match: {} }]);
             cursor.pipeline.push({ [${out}]: 'second_read' });
             await cursor.toArray()`,
            protectedConnectionId
          ]
        ] as const) {
          await runTab(code, { connectionId });
        }
        const names = async (name: string) =>
          (await client.db(name).listCollections().toArray()).map((c) => c.name);
        expect(await names(DB)).not.toContain('second_read');
        expect(await names(guardedDb)).toEqual(['victim']);
      } finally {
        await client.db(guardedDb).dropDatabase();
      }
    });

    it('sends the same shapes to the right database when every read answers the same', async () => {
      // The positive side of the case above: each write is allowed here, and lands in the tab's
      // database, because the protected database is another one.
      const guardedDb = `${DB}_steady_read`;
      const scopedId = seedConnection(app, {
        name: 'exec-conn-steady-read',
        uri: URI,
        writeProtection: { enabled: true, protectedDatabases: [guardedDb] }
      });
      const out = "'$' + 'out'";
      const made = ['steady_pipeline', 'steady_map_reduce', 'steady_cursor'];
      const names = async () =>
        (await client.db(DB).listCollections().toArray()).map((c) => c.name);
      try {
        for (const code of [
          `const p = []; Object.defineProperty(p, 0, { enumerable: true, get() {
             return { [${out}]: 'steady_pipeline' }; } });
           await db.command({ aggregate: 'items', pipeline: p, cursor: {} })`,
          `const c = { mapReduce: 'items', map: 'function() { emit(1, 1); }', reduce: 'function(k, v) { return 1; }' };
           Object.defineProperty(c, 'out', { enumerable: true, get() {
             return { replace: 'steady_map_reduce', db: '${DB}' }; } });
           await db.command(c)`,
          `await db.items.aggregate([{ $match: {} }, { [${out}]: 'steady_cursor' }]).toArray()`
        ]) {
          const { result } = await runTab(code, { connectionId: scopedId });
          expect({ code, error: result.error }).toEqual({ code, error: undefined });
        }
        expect(await names()).toEqual(expect.arrayContaining(made));
        expect(await client.db(DB).collection('steady_pipeline').countDocuments()).toBe(12);
        const inGuarded = await client.db(guardedDb).listCollections().toArray();
        expect(inGuarded).toEqual([]);
      } finally {
        for (const name of made)
          await client
            .db(DB)
            .collection(name)
            .drop()
            .catch(() => {});
      }
    });

    it('refuses a server command on a connection with some protection, wherever it runs', async () => {
      // Harmless commands stand in for `shutdown`: each is refused before it is sent.
      const scopedId = seedConnection(app, {
        name: 'exec-conn-server-commands',
        uri: URI,
        writeProtection: { enabled: true, protectedDatabases: [`${DB}_elsewhere`] }
      });
      for (const code of [
        'await db.adminCommand({ setParameter: 1, logLevel: 0 })',
        'await db.command({ killOp: 1, op: 999999999 })',
        'await db.admin().command({ setParameter: 1, logLevel: 0 })'
      ]) {
        const { result } = await runTab(code, { connectionId: scopedId });
        expect({ code, error: result.error }).toEqual({
          code,
          error: expect.stringContaining('which changes the server')
        });
      }
      const { result } = await runTab('await db.adminCommand({ ping: 1 })', {
        connectionId: scopedId
      });
      expect(result.error).toBeUndefined();
    });

    it('judges a raw command by the protected database it writes to', async () => {
      // The tab's database is not protected, and the command names a protected one.
      const guardedDb = `${DB}_guarded`;
      await client.db(guardedDb).dropDatabase();
      await client.db(guardedDb).collection('victim').insertOne({ n: 1 });
      const scopedId = seedConnection(app, {
        name: 'exec-conn-protected-db',
        uri: URI,
        writeProtection: { enabled: true, protectedDatabases: [guardedDb] }
      });
      try {
        for (const code of [
          `db.command({ aggregate: 'items', pipeline: [{ $out: { db: '${guardedDb}', coll: 'copied' } }], cursor: {} })`,
          `db.adminCommand({ renameCollection: '${guardedDb}.victim', to: '${guardedDb}.moved' })`,
          `db.admin().command({ renameCollection: '${DB}.items', to: '${guardedDb}.victim', dropTarget: true })`
        ]) {
          const { result } = await runTab(code, { connectionId: scopedId });
          expect({ code, error: result.error }).toEqual({
            code,
            error: expect.stringContaining('Write protection blocked')
          });
        }
        // The server refuses a write stage inside a sub-pipeline, so it cannot go around the guard.
        const { result } = await runTab(
          `db.items.aggregate([{ $unionWith: { coll: 'items', pipeline: [{ $out: { db: '${guardedDb}', coll: 'copied' } }] } }]).toArray()`,
          { connectionId: scopedId }
        );
        expect(result.error).toBe("$out is not allowed within a $unionWith's sub-pipeline");
        const names = (await client.db(guardedDb).listCollections().toArray()).map((c) => c.name);
        expect(names).toEqual(['victim']);
        expect(await client.db(guardedDb).collection('victim').countDocuments()).toBe(1);
        expect(await client.db(DB).collection('items').countDocuments()).toBe(12);
      } finally {
        await client.db(guardedDb).dropDatabase();
      }
    });

    describe('the server decides the bypass', () => {
      async function protectedTab(code: string) {
        await client.db(DB).collection('confirmed').deleteMany({});
        await client
          .db(DB)
          .collection('confirmed')
          .insertMany([{ n: 1 }] as never[]);
        return app.caller.tab.addQuery({
          connectionId: protectedConnectionId,
          dbName: DB,
          code,
          title: 'confirm',
          panelId: app.defaultPanelId
        });
      }
      const DELETE = "db.collection('confirmed').deleteMany({})";
      const count = () => client.db(DB).collection('confirmed').countDocuments();
      const resultOf = async (id: string) =>
        ((await app.caller.tab.get({ id })) as { result?: { error?: string } }).result;

      it('a confirm of other code runs nothing', async () => {
        const tab = await protectedTab(DELETE);
        const digest = await writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 1,
          database: DB,
          code: "db.collection('confirmed').find()"
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-confirm-other',
          confirmedWrite: { digest }
        });
        expect((await resultOf(tab.id))?.error).toContain('Write protection blocked');
        expect(await count()).toBe(1);
      });

      it('digests the exact stored code: a trailing space is other code', async () => {
        // A new tab's code is trimmed when it is created; an edit keeps it as typed.
        const tab = await protectedTab(DELETE);
        await app.caller.tab.setCode({ id: tab.id, code: `${DELETE} ` });
        const digest = await writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 1,
          database: DB,
          code: DELETE
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-confirm-trim',
          confirmedWrite: { digest }
        });
        expect(await count()).toBe(1);
      });

      it('a stale confirm on an unprotected target is not needed and not used', async () => {
        await client.db(DB).collection('confirmed').deleteMany({});
        await client
          .db(DB)
          .collection('confirmed')
          .insertMany([{ n: 1 }] as never[]);
        const tab = await app.caller.tab.addQuery({
          connectionId,
          dbName: DB,
          code: DELETE,
          title: 'unprotected',
          panelId: app.defaultPanelId
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-unprotected-stale',
          confirmedWrite: { digest: 'f'.repeat(64) }
        });
        expect(await count()).toBe(0);
      });

      it('a confirm from another configuration revision runs nothing', async () => {
        const tab = await protectedTab(DELETE);
        const digest = await writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 2,
          database: DB,
          code: DELETE
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-confirm-rev',
          confirmedWrite: { digest }
        });
        expect(await count()).toBe(1);
      });

      it('a confirm of the exact code runs it', async () => {
        const tab = await protectedTab(DELETE);
        const digest = await writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 1,
          database: DB,
          code: DELETE
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-confirm-exact',
          confirmedWrite: { digest }
        });
        expect(await count()).toBe(0);
      });

      it('a confirm on a connection at revision 2 runs, digested with its revision', async () => {
        const revisedId = seedConnection(app, {
          name: 'exec-conn-protected-rev2',
          uri: URI,
          writeProtection: { enabled: true },
          configRevision: 2
        });
        await client.db(DB).collection('confirmed').deleteMany({});
        await client
          .db(DB)
          .collection('confirmed')
          .insertMany([{ n: 1 }] as never[]);
        const tab = await app.caller.tab.addQuery({
          connectionId: revisedId,
          dbName: DB,
          code: DELETE,
          title: 'confirm rev 2',
          panelId: app.defaultPanelId
        });
        const digest = await writeConfirmationDigest({
          connectionId: revisedId,
          configRevision: 2,
          database: DB,
          code: DELETE
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-confirm-rev2',
          confirmedWrite: { digest }
        });
        expect(await count()).toBe(0);
      });

      it('an auto-run ignores a valid confirm: nobody pressed Run', async () => {
        const tab = await protectedTab(DELETE);
        const digest = await writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 1,
          database: DB,
          code: DELETE
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: 'op-auto-confirmed',
          confirmedWrite: { digest },
          origin: 'autoRun'
        });
        expect((await resultOf(tab.id)) as { autoRunStopped?: boolean }).toMatchObject({
          autoRunStopped: true
        });
        expect(await count()).toBe(1);
      });
    });

    describe('an auto-run on open', () => {
      async function autoRunTab(code: string) {
        const tab = await app.caller.tab.addQuery({
          connectionId,
          dbName: DB,
          code,
          title: 'auto-run',
          panelId: app.defaultPanelId
        });
        await app.caller.tab.execute({
          id: tab.id,
          operationId: `op-auto-${tab.id}`,
          origin: 'autoRun'
        });
        return (
          (await app.caller.tab.get({ id: tab.id })) as {
            result?: { error?: string; autoRunStopped?: boolean; value?: unknown };
          }
        ).result;
      }

      it('stops at a write on an unprotected connection, and writes nothing', async () => {
        await client.db(DB).collection('auto').deleteMany({});
        const result = await autoRunTab("db.collection('auto').insertOne({ n: 1 })");
        expect(result?.autoRunStopped).toBe(true);
        expect(result?.error).toContain('Auto-run stopped');
        expect(await client.db(DB).collection('auto').countDocuments()).toBe(0);
      });

      it('stops even when the code catches the refusal', async () => {
        await client.db(DB).collection('auto').deleteMany({});
        const result = await autoRunTab(
          "try { await db.collection('auto')['insert' + 'One']({}) } catch (e) {} 'went on'"
        );
        expect(result?.autoRunStopped).toBe(true);
        expect(result?.value).toBeUndefined();
        expect(await client.db(DB).collection('auto').countDocuments()).toBe(0);
      });

      it('runs a read', async () => {
        const result = await autoRunTab("db.collection('items').find({ n: 1 })");
        expect(result?.autoRunStopped).toBeUndefined();
        expect(result?.value).toHaveLength(1);
      });
    });

    it("refuses a write through a collection's db handle", async () => {
      // `Collection.db` is the driver's raw Db. The text scan sees no write method name here, so
      // the driver guard is the one that has to refuse it.
      await client.db(DB).collection('guarded_db').deleteMany({});
      await client
        .db(DB)
        .collection('guarded_db')
        .insertMany([{ n: 1 }] as never[]);

      const { result } = await runTab(
        "const raw = db.collection('guarded_db').db; return raw.collection('guarded_db')['delete' + 'Many']({})",
        { connectionId: protectedConnectionId }
      );

      expect(result.error).toContain('Write protection blocked');
      expect(await client.db(DB).collection('guarded_db').countDocuments()).toBe(1);
    });

    it('names every destructive operation it found, not just the first', async () => {
      const { result } = await runTab(
        "await db.collection('guarded').insertOne({ n: 3 });\nreturn db.collection('guarded').deleteMany({ n: 3 })",
        { connectionId: protectedConnectionId }
      );

      expect(result.error).toContain('insertOne');
      expect(result.error).toContain('deleteMany');
    });

    it('lets the query through once the user confirms', async () => {
      await client
        .db(DB)
        .collection('guarded')
        .deleteMany({})
        .catch(() => {});
      await client
        .db(DB)
        .collection('guarded')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      const { result } = await runTab("db.collection('guarded').deleteMany({})", {
        connectionId: protectedConnectionId,
        bypassWriteProtection: true
      });

      expect(result.error).toBeUndefined();
      expect(await client.db(DB).collection('guarded').countDocuments()).toBe(0);
    });

    it('leaves a read alone on a protected connection', async () => {
      const { result } = await runTab("db.collection('items').find()", {
        connectionId: protectedConnectionId
      });

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(12);
    });

    /**
     * The four spellings the SOURCE-TEXT scan cannot see, against a real server.
     *
     * `detectDestructiveOperations` matches regular expressions over the code, so each of these
     * reaches the driver with the scan reporting nothing. Enforcement is in the driver proxy
     * (`providers/mongodb/script/dbProxy/writeGuard.ts`); the unit suite pins the refusal in isolation, and these pin that
     * the documents are still there afterwards.
     */
    describe('the spellings the text scan cannot see', () => {
      async function seedGuarded(): Promise<void> {
        await client
          .db(DB)
          .collection('guarded')
          .deleteMany({})
          .catch(() => {});
        await client
          .db(DB)
          .collection('guarded')
          .insertMany([{ n: 1 }, { n: 2 }] as never[]);
      }

      const bypasses: Array<[string, string]> = [
        ['bracket notation', "db.collection('guarded')['deleteMany']({})"],
        [
          'a method name built at runtime',
          "const c = db.collection('guarded'); const f = 'delete' + 'Many'; return c[f]({})"
        ],
        [
          'an alias bound before the call',
          "const c = db.collection('guarded'); const wipe = c.deleteMany.bind(c); return wipe({})"
        ],
        ['a raw command document', "db.command({ drop: 'guarded' })"],
        [
          'an aggregation whose $out stage is assembled at runtime',
          "const stage = { ['$' + 'out']: 'guarded_copy' }; return db.collection('items').aggregate([{ $match: {} }, stage]).toArray()"
        ]
      ];

      for (const [label, code] of bypasses) {
        it(`refuses ${label}, and the data survives`, async () => {
          await seedGuarded();

          const { result } = await runTab(code, { connectionId: protectedConnectionId });

          expect(result.error).toContain('Write protection blocked');
          expect(await client.db(DB).collection('guarded').countDocuments()).toBe(2);
        });
      }
    });

    /**
     * `tab.executePreview` runs caller-supplied code and had NO write protection at all — not
     * the text scan, and no bypass input either — so a protected connection could be emptied
     * through it. There is deliberately no bypass on this path: a preview that writes is a
     * preview that should have been an execute.
     */
    it('refuses a write from executePreview, which had no protection at all', async () => {
      await client
        .db(DB)
        .collection('guarded')
        .deleteMany({})
        .catch(() => {});
      await client
        .db(DB)
        .collection('guarded')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      const result = await app.caller.tab.executePreview({
        connectionId: protectedConnectionId,
        dbName: DB,
        code: "db.collection('guarded').deleteMany({})"
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Write protection blocked');
      expect(await client.db(DB).collection('guarded').countDocuments()).toBe(2);
    });
  });

  // executePreview — the aggregation builder's stage preview

  describe('tab.executePreview', () => {
    it('returns documents inline without touching any tab', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find({ tag: 'even' })"
      });

      expect(result.success).toBe(true);
      expect(result.result).toHaveLength(6);
      expect(result.collectionName).toBe('items');
    });

    it('caps a preview at 200 documents', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('many').find()"
      });

      expect(result.result).toHaveLength(200);
      expect(result.hasMore).toBe(true);
    });

    it('raises the cap to the standard 1000 when noLimit is set', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('many').find()",
        noLimit: true
      });

      expect(result.result).toHaveLength(250);
      expect(result.hasMore).toBe(false);
    });

    it('returns a query plan instead of documents when explain is asked for', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find({ tag: 'even' })",
        explain: true,
        explainVerbosity: 'executionStats'
      });

      expect(result.success).toBe(true);
      expect(result.result).toHaveProperty('queryPlanner');
      expect(result.result).toHaveProperty('executionStats');
    });

    it('returns its failure rather than throwing, so the builder can show it inline', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('items').aggregate([{ $nope: {} }])"
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('$nope');
      expect(result.result).toBeUndefined();
    });

    it('carries captured logs back with the preview', async () => {
      const result = await app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "console.log('preview log');\nreturn 1"
      });

      expect(result.logs!.some((l) => l.message.includes('preview log'))).toBe(true);
    });
  });

  // executeGenerated — inline edits and document operations

  describe('tab.executeGenerated', () => {
    it('performs the write and reports the driver result', async () => {
      const result = await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        code: "db.collection('generated').insertOne({ n: 99 })"
      });

      expect(result.success).toBe(true);
      expect(await client.db(DB).collection('generated').countDocuments({ n: 99 })).toBe(1);
    });

    it('is refused on a write-protected connection unless bypassed', async () => {
      const blocked = await app.caller.tab.executeGenerated({
        connectionId: protectedConnectionId,
        dbName: DB,
        code: "db.collection('generated').insertOne({ n: 100 })"
      });

      expect(blocked.success).toBe(false);
      expect(blocked.error).toContain('Write protection blocked');
      expect(await client.db(DB).collection('generated').countDocuments({ n: 100 })).toBe(0);

      // A digest of other code confirms nothing.
      const code = "db.collection('generated').insertOne({ n: 100 })";
      const digestOf = (text: string) =>
        writeConfirmationDigest({
          connectionId: protectedConnectionId,
          configRevision: 1,
          database: DB,
          code: text
        });
      const wrong = await app.caller.tab.executeGenerated({
        connectionId: protectedConnectionId,
        dbName: DB,
        code,
        confirmedWrite: { digest: await digestOf('db.other.drop()') }
      });
      expect(wrong.success).toBe(false);
      expect(wrong.error).toContain('Write protection blocked');

      const allowed = await app.caller.tab.executeGenerated({
        connectionId: protectedConnectionId,
        dbName: DB,
        code,
        confirmedWrite: { digest: await digestOf(code) }
      });

      expect(allowed.success).toBe(true);
      expect(await client.db(DB).collection('generated').countDocuments({ n: 100 })).toBe(1);
    });

    it('logs an update as a grid mutation with the user origin', async () => {
      await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        code: "db.collection('generated').updateOne({ n: 99 }, { $set: { marker: 'gen-log' } })"
      });

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['mutation'],
        connectionId
      });
      const log = logs.find((l) => l.requestPreview?.includes('gen-log'));
      expect(log).toMatchObject({
        origin: 'user',
        state: 'success',
        source: 'grid',
        category: 'mutation',
        action: 'apply'
      });
      expect(targetOf(log!).collection).toBe('generated');
    });

    it('returns its error rather than throwing', async () => {
      const result = await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        code: "db.collection('generated').updateOne({ n: 1 }, { $badOperator: { x: 1 } })"
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('$badOperator');
    });
  });

  // Executor edge cases

  /**
   * Four shapes that look fine in review and are not, each pinned at the right behaviour.
   */
  describe('code the executor used to get wrong', () => {
    it('runs a query that ends in a line comment', async () => {
      const { result } = await runTab("db.collection('items').find() // just the evens, later");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(12);
    });

    it('runs the same query with a block comment', async () => {
      const { result } = await runTab("db.collection('items').find() /* just the evens */");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(12);
    });

    /**
     * The expression wrap puts the code inside parentheses, where a trailing `;` cannot sit.
     * Ending a query with a semicolon is ordinary, and falling back to statement mode for it
     * would answer `undefined` — an empty result panel for a query that ran fine.
     */
    it('runs a query that ends in a semicolon, and still returns its value', async () => {
      const { result } = await runTab("db.collection('items').find({ tag: 'even' });");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
    });

    it('runs a query that ends in a semicolon followed by a comment', async () => {
      const { result } = await runTab("db.collection('items').find(); // everything");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(12);
    });

    /**
     * `documentCodegen` emits exactly this statement when a document is saved from the result
     * viewer, and `generateUpdateCode` `$set`s the WHOLE document — so before the fix, editing
     * any one field rewrote every Long and Decimal128 field in that document as a double: the
     * BSON type was gone and `Long("9007199254740993")` came back one short. The globals build
     * real BSON now, and the run still reports success.
     */
    it('keeps Long and Decimal128 intact when codegen writes them back', async () => {
      await client
        .db(DB)
        .collection('money')
        .deleteMany({})
        .catch(() => {});
      await client
        .db(DB)
        .collection('money')
        .insertOne({
          _id: 'p1',
          price: Decimal128.fromString('1.10'),
          big: Long.fromString('9007199254740993')
        } as never);

      const result = await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        // Byte for byte what documentCodegen emits for these two fields.
        code: 'db.collection(\'money\').updateOne({ _id: \'p1\' }, { $set: { price: Decimal128("1.10"), big: Long("9007199254740993") } })'
      });
      expect(result.success).toBe(true);

      const after = (await client
        .db(DB)
        .collection('money')
        .findOne({ _id: 'p1' as never })) as Record<string, any>;

      expect(after['price']).toBeInstanceOf(Decimal128);
      expect(after['price'].toString()).toBe('1.10');
      expect(after['big']).toBeInstanceOf(Long);
      expect(after['big'].toString()).toBe('9007199254740993');
    });

    /**
     * The old wrap became `return await <stmt1>; <stmt2>`, so everything after the first
     * statement was unreachable — and the run reported success carrying the first statement's
     * value. Two writes pasted one under the other performed ONE of them.
     */
    it('runs every statement when the code has no `return`', async () => {
      await client
        .db(DB)
        .collection('dropped')
        .deleteMany({})
        .catch(() => {});

      const { result } = await runTab(
        "db.collection('dropped').insertOne({ which: 'first' })\ndb.collection('dropped').insertOne({ which: 'second' })",
        { bypassWriteProtection: true }
      );

      expect(result.error).toBeUndefined();
      const written = await client.db(DB).collection('dropped').find().toArray();
      expect(written.map((d) => d['which']).sort()).toEqual(['first', 'second']);
    });

    it('runs every statement once the code opens with a `return`-bearing body', async () => {
      await client
        .db(DB)
        .collection('dropped')
        .deleteMany({})
        .catch(() => {});

      const { result } = await runTab(
        "await db.collection('dropped').insertOne({ which: 'first' });\nreturn db.collection('dropped').insertOne({ which: 'second' })",
        { bypassWriteProtection: true }
      );

      expect(result.error).toBeUndefined();
      const written = await client.db(DB).collection('dropped').find().toArray();
      expect(written.map((d) => d['which']).sort()).toEqual(['first', 'second']);
    });

    /** The `return` does not have to be the first thing on its line. */
    it('runs a `return` that is not at the start of a line', async () => {
      const { result } = await runTab(
        "const c = db.collection('items'); return c.find({ tag: 'odd' })"
      );

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
    });

    /**
     * The cap is not decided by a regex over the source text: a `.limit(` inside a comment would
     * send the cursor down the uncapped `toArray()` branch and materialize the whole collection
     * into the sidecar's heap, which is the OOM the cap exists to prevent.
     */
    it('keeps the result cap when `.limit(` only appears in a comment', async () => {
      const { result } = await runTab("db.collection('many').find() /* no .limit( needed */", {
        resultLimit: 10
      });

      expect(docs(result)).toHaveLength(10);
      expect(result.hasMore).toBe(true);
    });

    it('keeps the result cap when `$limit` only appears in a string', async () => {
      const { result } = await runTab(
        "db.collection('many').find({ note: { $ne: 'use $limit here' } })",
        { resultLimit: 10 }
      );

      expect(docs(result)).toHaveLength(10);
      expect(result.hasMore).toBe(true);
    });

    it('still stands aside for a `.limit()` the query actually called', async () => {
      const { result } = await runTab("db.collection('many').find().limit(25)", {
        resultLimit: 10
      });

      expect(docs(result)).toHaveLength(25);
      expect(result.hasMore).toBe(false);
    });

    it('still stands aside for a `$limit` stage in the pipeline', async () => {
      const { result } = await runTab("db.collection('many').aggregate([{ $limit: 25 }])", {
        resultLimit: 10
      });

      expect(docs(result)).toHaveLength(25);
      expect(result.hasMore).toBe(false);
    });

    describe('the cap asks the returned cursor, not the script', () => {
      const capped = { resultLimit: 10 };
      const CASES: Array<[string, string, number, boolean]> = [
        [
          'a limited cursor the script did not return',
          'db.many.find().limit(2).toArray(); return db.many.find()',
          10,
          true
        ],
        [
          'a $limit pipeline the script did not return',
          'db.many.aggregate([{ $limit: 2 }]); return db.many.find()',
          10,
          true
        ],
        [
          'an aggregate without $limit next to one with it',
          'db.many.aggregate([{ $limit: 2 }]); return db.many.aggregate([{ $match: {} }])',
          10,
          true
        ],
        [
          'a clone taken before the limit',
          'const c = db.many.find(); const d = c.clone(); c.limit(2); return d',
          10,
          true
        ],
        ['a clone of a limited cursor', 'return db.many.find().limit(25).clone()', 25, false],
        [
          'a cursor limited after it was made',
          'const c = db.many.find(); c.limit(25); return c',
          25,
          false
        ],
        ['a limit in the find options', 'return db.many.find({}, { limit: 25 })', 25, false],
        ['a limit of 0, which the driver reads as none', 'return db.many.find().limit(0)', 10, true]
      ];
      for (const [label, code, count, hasMore] of CASES) {
        it(label, async () => {
          const { result } = await runTab(code, capped);
          expect(result.error).toBeUndefined();
          expect({ count: docs(result).length, hasMore: result.hasMore }).toEqual({
            count,
            hasMore
          });
        });
      }
    });

    /**
     * The auto-explain RE-RUNS the query, so a pipeline with `$out` / `$merge` must be exempt
     * or the write happens twice. The `HAS_WRITE_SIDE_EFFECTS` regex cannot see a stage the
     * code assembled at runtime — the proxy watches the pipeline the driver was actually
     * handed. No explain stats is how "it did not re-run" shows from out here.
     */
    it('skips the auto-explain re-run for an $out stage built at runtime', async () => {
      await client
        .db(DB)
        .collection('out_target')
        .drop()
        .catch(() => {});

      const { result } = await runTab(
        "db.collection('items').aggregate([{ $match: { tag: 'even' } }, Object.fromEntries([['$' + 'out', 'out_target']])])",
        { bypassWriteProtection: true }
      );

      expect(result.error).toBeUndefined();
      expect(result.explainStats).toBeUndefined();
      expect(await client.db(DB).collection('out_target').countDocuments()).toBe(6);
    });

    it('still collects explain stats for an ordinary find', async () => {
      const { result } = await runTab("db.collection('items').find({ tag: 'even' })");

      expect(result.error).toBeUndefined();
      expect(result.explainStats).toBeDefined();
    });

    /**
     * The explain runs on a clone of the cursor the query built, not on a second run of the code,
     * so a statement body that returns a cursor gets stats too (`mongoKernel.ts`,
     * `shouldExplain`).
     */
    it('collects explain stats for a multi-statement query that returns a cursor', async () => {
      const { result } = await runTab(
        "const c = db.collection('items');\nreturn c.find({ tag: 'even' })"
      );

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
      expect(result.explainStats).toBeDefined();
    });

    /**
     * `db.orders.find()`: the shell's collection shorthand, and the other thing everyone arriving
     * from mongosh types. The driver has no such property, so without the shorthand it would answer
     * `undefined is not an object (evaluating 'db.orders.find')`, which reads like a broken app.
     */
    it('runs the mongosh collection shorthand', async () => {
      const { result } = await runTab("db.items.find({ tag: 'even' })");

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
      // The shorthand is a real collection handle, so the tab knows what it read.
      expect(result.collectionName).toBe('items');
    });

    it('chains off the shorthand the way the explicit form does', async () => {
      const { result } = await runTab('db.items.find().sort({ n: -1 }).limit(3)');

      expect(result.error).toBeUndefined();
      expect(docs(result).map((d) => d['n'])).toEqual([11, 10, 9]);
    });

    it('runs a write through the shorthand', async () => {
      await client
        .db(DB)
        .collection('shorthand_writes')
        .deleteMany({})
        .catch(() => {});

      const { result } = await runTab("db.shorthand_writes.insertOne({ via: 'shorthand' })", {
        bypassWriteProtection: true
      });

      expect(result.error).toBeUndefined();
      expect(await client.db(DB).collection('shorthand_writes').countDocuments()).toBe(1);
    });

    it('still gives the real Db methods precedence over a collection of the same name', async () => {
      // `db.stats` is the driver's own method; the shorthand must not shadow it.
      const { result } = await runTab('db.stats()');

      expect(result.error).toBeUndefined();
      expect((result.value as Record<string, unknown>)['db']).toBe(DB);
    });

    it('leaves `then` alone, so a query can return db itself', async () => {
      const { result } = await runTab('db.databaseName');

      expect(result.error).toBeUndefined();
      expect(result.value).toBe(DB);
    });

    /**
     * The first thing anyone arriving from mongosh types. The sandbox is the Node driver, where the
     * second argument to `find` is an options bag, so a projection passed there would run happily
     * and return every field, which reads exactly like a working projection until someone notices
     * the extra data.
     */
    it('refuses a mongosh projection instead of silently ignoring it', async () => {
      const { result } = await runTab("db.collection('items').find({}, { n: 1 })");

      expect(result.error).toContain('mongo shell syntax');
      expect(result.error).toContain('.project({ n: 1 })');
      expect(result.value).toBeUndefined();
    });

    it('runs the driver spelling of the same query', async () => {
      const { result } = await runTab(
        "db.collection('items').find({ tag: 'even' }, { projection: { n: 1 } })"
      );

      expect(result.error).toBeUndefined();
      expect(docs(result)).toHaveLength(6);
      expect(Object.keys(docs(result)[0]!).sort()).toEqual(['_id', 'n']);
    });

    it('runs the cursor spelling of the same query', async () => {
      const { result } = await runTab(
        "db.collection('items').find({ tag: 'even' }).project({ n: 1 })"
      );

      expect(result.error).toBeUndefined();
      expect(Object.keys(docs(result)[0]!).sort()).toEqual(['_id', 'n']);
    });

    /**
     * The expression wrap adds a closing `)`, which must not close one the user left open:
     * a half-typed `deleteMany(` would otherwise compile as `deleteMany()` and empty the
     * collection. It has to come back as the syntax error it is.
     */
    it('refuses a half-typed call rather than completing it', async () => {
      const before = await client.db(DB).collection('items').countDocuments();

      const { result } = await runTab("db.collection('items').deleteMany(", {
        bypassWriteProtection: true
      });

      expect(result.error).toMatch(/Unexpected|Expected|SyntaxError/);
      expect(result.value).toBeUndefined();
      expect(await client.db(DB).collection('items').countDocuments()).toBe(before);
    });
  });

  describe('operation identity over the wire', () => {
    async function addTab(code: string) {
      return app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code,
        title: 'identity',
        panelId: app.defaultPanelId
      });
    }

    /**
     * Every run keeps its outcome, a tab run too: a retry of a settled ID answers with that outcome
     * and runs nothing. The ID never runs twice.
     */
    it('a tab.execute retried after it settled answers with its kept outcome and runs nothing', async () => {
      const tab = await addTab("db.collection('items').countDocuments({})");
      await app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-1' });
      const logsBefore = await activityRows(app.caller.operationLogs, { connectionId });

      expect(await app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-1' })).toEqual({
        success: true
      });
      const logsAfter = await activityRows(app.caller.operationLogs, { connectionId });
      expect(logsAfter.length).toBe(logsBefore.length);
    });

    it('a tab.execute retried after its outcome was evicted is OPERATION_EXPIRED and runs nothing', async () => {
      const tab = await addTab("db.collection('items').countDocuments({})");
      await app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-evicted' });
      // Past the five minutes a kept outcome lives: the registry's own clock, moved on.
      const registry = app.runtime.queryRunCoordinator.registry as unknown as { now: () => number };
      const realNow = registry.now;
      registry.now = () => realNow() + 6 * 60 * 1000;
      try {
        const logsBefore = await activityRows(app.caller.operationLogs, { connectionId });
        const error = await rejection<{ code: string; cause?: { code?: string } }>(
          app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-evicted' })
        );
        expect(error.code).toBe('NOT_FOUND');
        // The code the error formatter puts in `appCode`.
        expect(providerErrorCode(error.cause)).toBe('OPERATION_EXPIRED');
        const logsAfter = await activityRows(app.caller.operationLogs, { connectionId });
        expect(logsAfter.length).toBe(logsBefore.length);
      } finally {
        registry.now = realNow;
      }
    });

    it('a full registry with work running answers TOO_MANY_REQUESTS (PROVIDER_BUSY)', async () => {
      const registry = app.runtime.queryRunCoordinator.registry;
      const before = registry.stats().identities;
      // Fill the registry with active entries: nothing can rotate while work is active.
      const held: string[] = [];
      for (let i = before; i < 10_000; i++) {
        const id = `busy-${i}`;
        registry.admit(id, 'held');
        held.push(id);
      }
      try {
        const tab = await addTab("db.collection('items').countDocuments({})");
        const error = await rejection<{ code: string; cause?: unknown }>(
          app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-busy' })
        );
        expect(error.code).toBe('TOO_MANY_REQUESTS');
        expect(providerErrorCode(error.cause)).toBe('PROVIDER_BUSY');
        // A stale configuration carries the profile conflict's code.
        expect(providerErrorCode(new StaleProfileRevisionError('c1'))).toBe('PROFILE_CONFLICT');
      } finally {
        for (const id of held) registry.settle(id, undefined as never, false);
      }
    });

    it('a tab.execute reusing an ID for other code is REQUEST_CONFLICT', async () => {
      const tab = await addTab("db.collection('items').countDocuments({})");
      await app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-2' });
      await app.caller.tab.setCode({ id: tab.id, code: "db.collection('items').find()" });

      const error = await rejection<{ code: string; cause?: { code?: string } }>(
        app.caller.tab.execute({ id: tab.id, operationId: 'op-wire-2' })
      );
      expect(error.code).toBe('CONFLICT');
      expect(providerErrorCode(error.cause)).toBe('REQUEST_CONFLICT');
    });
  });

  describe("result writes in the tab's chain", () => {
    const CHART = { chartType: 'bar', xAxisField: 'n', aggregation: 'none' } as const;

    it('a result and a chart saved at the same moment both survive', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 5 })");
      const workspace = app.mcpModels.workspaceModel;

      // Both writes start before either lands. A write that read the tab first and merged into that
      // copy would drop what the other had added.
      await Promise.all([
        workspace.setTabResult(tabId, { value: [{ n: 'fresh' }] as never }),
        workspace.saveChartConfig(tabId, CHART as never)
      ]);

      const tab = await workspace.getQueryTab(tabId);
      expect(tab?.result?.chartConfig).toEqual(CHART as never);
      expect(tab?.result?.value).toEqual([{ n: 'fresh' }] as never);
    });

    it('the executing mark and a chart save at the same moment both survive', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 6 })");
      const workspace = app.mcpModels.workspaceModel;

      await Promise.all([
        workspace.saveChartConfig(tabId, CHART as never),
        workspace.setTabExecuting(tabId, 'op-mark')
      ]);

      const tab = await workspace.getQueryTab(tabId);
      expect(tab?.result?.chartConfig).toEqual(CHART as never);
      expect(tab?.result?.executing).toBe(true);
    });

    it('the completion event names the run that wrote the tab', async () => {
      const seen: Array<{ type: string; payload?: { operationId?: string } }> = [];
      const unsubscribe = subscribe((event) => seen.push(event as never));
      try {
        const { operationId } = await runTab("db.collection('items').find({ n: 9 })");
        const complete = seen.find((e) => e.type === 'tab:execute-complete');
        expect(complete?.payload?.operationId).toBe(operationId);
      } finally {
        unsubscribe();
      }
    });

    it("an assistant's tab keeps the cap it was created under when the user runs it", async () => {
      // The approved query_execute runs through the user's Run, which sends no cap of its own.
      const tab = await app.mcpModels.workspaceModel.addQueryTab({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()",
        title: 'assistant cap',
        mcpResultLimit: 3,
        source: 'mcp'
      });
      await app.caller.tab.execute({ id: tab.id, operationId: 'op-mcp-cap' });
      const after = (await app.caller.tab.get({ id: tab.id })) as {
        result?: { value?: unknown[]; hasMore?: boolean; resultLimit?: number };
      };
      expect(after.result?.value).toHaveLength(3);
      expect(after.result?.resultLimit).toBe(3);
      expect(after.result?.hasMore).toBe(true);
    });

    it("a run with no cap of its own takes the connection's result cap", async () => {
      const cappedId = seedConnection(app, { name: 'exec-conn-cap-4', uri: URI, resultCap: 4 });
      const { result } = await runTab("db.collection('items').find()", {
        connectionId: cappedId
      });
      expect(docs(result)).toHaveLength(4);
      expect(result.resultLimit).toBe(4);
    });

    it('a result write and a close, in any interleaving, leave no result', async () => {
      const repository = (app.mcpModels.workspaceModel as unknown as { repository: any })
        .repository;
      for (let delay = 0; delay < 8; delay++) {
        const { tabId } = await runTab("db.collection('items').find({ n: 2 })");
        const write = repository.updateTabResult(tabId, () => ({ value: [{ late: true }] }));
        for (let i = 0; i < delay; i++) await Promise.resolve();
        await Promise.all([write, repository.softDeleteTab(tabId)]);
        const row = app.sqlite
          .query('SELECT count(*) AS n FROM tab_results WHERE tab_id = ?')
          .get(tabId) as { n: number };
        expect(row.n).toBe(0);
      }
    });

    it('a result racing the close of its tab leaves no result on the closed tab', async () => {
      for (let i = 0; i < 5; i++) {
        const { tabId } = await runTab("db.collection('items').find({ n: 2 })");
        await Promise.all([
          app.mcpModels.workspaceModel.setTabResult(tabId, { value: [{ late: true }] as never }),
          app.caller.tab.remove({ id: tabId })
        ]);
        const row = app.sqlite
          .query('SELECT count(*) AS n FROM tab_results WHERE tab_id = ?')
          .get(tabId) as { n: number };
        expect(row.n).toBe(0);
      }
    });

    it('a re-run keeps the chart saved on the tab', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 3 })");
      await app.mcpModels.workspaceModel.saveChartConfig(tabId, CHART as never);
      await app.caller.tab.execute({ id: tabId, operationId: `op-rerun-${tabId}` });
      const tab = await app.mcpModels.workspaceModel.getQueryTab(tabId);
      expect(tab?.result?.chartConfig).toEqual(CHART as never);
    });

    it("an approved assistant's tab runs in the user sandbox, logged as MCP", async () => {
      const tab = await app.mcpModels.workspaceModel.addQueryTab({
        connectionId,
        dbName: DB,
        code: "typeof fetch === 'function' && !String(fetch).includes('deniedFetch')",
        title: 'approved',
        source: 'mcp'
      });
      const runs = spyOn(app.runtime.queryRunCoordinator, 'run');
      try {
        await app.caller.tab.execute({ id: tab.id, operationId: `op-mt21-${tab.id}` });
        const input = runs.mock.calls[0]?.[0] as { policy: Record<string, unknown> };
        expect(input.policy).toMatchObject({ sandboxOrigin: 'user', logOrigin: 'mcp' });
      } finally {
        runs.mockRestore();
      }
    });

    it("tab.execute passes the tab's read preference", async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find({ n: 4 })",
        title: 'read preference',
        panelId: app.defaultPanelId
      });
      await app.caller.tab.setReadPreference({ id: tab.id, readPreference: 'secondaryPreferred' });
      const runs = spyOn(app.runtime.queryRunCoordinator, 'run');
      try {
        await app.caller.tab.execute({ id: tab.id, operationId: `op-rp-${tab.id}` });
        const input = runs.mock.calls[0]?.[0] as { request: { readPreference?: string } };
        expect(input.request.readPreference).toBe('secondaryPreferred');
      } finally {
        runs.mockRestore();
      }
    });

    it('a refusal while a run of the tab is in flight answers FORBIDDEN', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId: protectedConnectionId,
        dbName: DB,
        code: 'await new Promise((resolve) => setTimeout(resolve, 400)); 1',
        title: 'in flight',
        panelId: app.defaultPanelId
      });
      const running = app.caller.tab.execute({ id: tab.id, operationId: `op-slow-${tab.id}` });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await app.caller.tab.setCode({ id: tab.id, code: "db.collection('items').deleteMany({})" });

      const error = await rejection<{ code: string; message: string }>(
        app.caller.tab.execute({ id: tab.id, operationId: `op-refused-${tab.id}` })
      );
      expect(error.code).toBe('FORBIDDEN');
      expect(error.message).toContain('Write protection blocked');
      await running;
      expect(await client.db(DB).collection('items').countDocuments()).toBeGreaterThan(0);
    });

    it('a result for a removed tab writes nothing and answers false', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 7 })");
      await app.caller.tab.remove({ id: tabId });

      const written = await app.mcpModels.workspaceModel.setTabResult(tabId, { value: [] });
      expect(written).toBe(false);
      const row = app.sqlite
        .query('SELECT count(*) AS n FROM tab_results WHERE tab_id = ?')
        .get(tabId) as { n: number };
      expect(row.n).toBe(0);
    });
  });

  describe('the stored payload version', () => {
    function storedResult(tabId: string): string | null {
      const row = app.sqlite
        .query('SELECT result FROM tab_results WHERE tab_id = ?')
        .get(tabId) as {
        result: string | null;
      } | null;
      return row?.result ?? null;
    }

    it('a run writes version 1 into the stored result', async () => {
      const { tabId, result } = await runTab("db.collection('items').find({ n: 2 })");
      expect(JSON.parse(storedResult(tabId)!).version).toBe(1);
      expect((result as { version?: number }).version).toBe(1);
    });

    it('a stored v1 result (no version) reads as before', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 3 })");
      const v1 = JSON.parse(storedResult(tabId)!);
      delete v1.version;
      app.sqlite
        .query('UPDATE tab_results SET result = ? WHERE tab_id = ?')
        .run(JSON.stringify(v1), tabId);

      const tab = (await app.caller.tab.get({ id: tabId })) as { result?: Record<string, unknown> };
      expect(tab.result?.['value']).toEqual(v1.value);
      expect(tab.result?.['error']).toBeUndefined();
    });

    it('a stored result of an unknown version reads as unavailable, and the read leaves the row', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 4 })");
      const later = JSON.stringify({ version: 99, rows: [{ n: 4 }] });
      app.sqlite.query('UPDATE tab_results SET result = ? WHERE tab_id = ?').run(later, tabId);

      const tab = (await app.caller.tab.get({ id: tabId })) as { result?: Record<string, unknown> };
      expect(tab.result?.['error']).toContain('newer version of Monghoul');
      expect(tab.result?.['value']).toBeUndefined();
      expect(storedResult(tabId)).toBe(later);
    });
  });

  describe('every write of a stored result carries the version', () => {
    function stored(tabId: string): Record<string, unknown> {
      const row = app.sqlite
        .query('SELECT result FROM tab_results WHERE tab_id = ?')
        .get(tabId) as {
        result: string;
      };
      return JSON.parse(row.result);
    }
    const CHART = { chartType: 'bar', xAxisField: 'n', aggregation: 'none' } as const;

    it('a new tab opened with a chart', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()",
        title: 'with a chart',
        panelId: app.defaultPanelId,
        chartConfig: CHART
      });
      expect(stored(tab.id)).toMatchObject({ version: 1, chartConfig: CHART });
    });

    it('a chart saved and an executing mark on a tab that never ran', async () => {
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()",
        title: 'never ran',
        panelId: app.defaultPanelId
      });
      await app.mcpModels.workspaceModel.saveChartConfig(tab.id, CHART as never);
      expect(stored(tab.id)).toMatchObject({ version: 1, chartConfig: CHART });
      await app.mcpModels.workspaceModel.setTabExecuting(tab.id, 'op-x');
      expect(stored(tab.id)).toMatchObject({ version: 1, executing: true });
    });

    it('the first write after an unknown version replaces it with the form of this build', async () => {
      const { tabId } = await runTab("db.collection('items').find({ n: 8 })");
      app.sqlite
        .query('UPDATE tab_results SET result = ? WHERE tab_id = ?')
        .run(JSON.stringify({ version: 99, rows: [] }), tabId);

      await app.mcpModels.workspaceModel.setTabExecuting(tabId, 'op-y');
      const row = stored(tabId);
      expect(row['version']).toBe(1);
      expect(row['rows']).toBeUndefined();
    });
  });

  // storeResultDocs: 'off'

  /**
   * The connection setting that keeps result documents off disk, end to end.
   *
   * The unit tests pin the strip; these pin that it is REACHED — from a real query, through
   * `ExecutionService.persist` into `tab_results`, and through `prepareQueryResponse` into
   * `operation_logs`. Both were separate write paths before this setting existed, and a gate on
   * one of them is a setting that does not work.
   *
   * They also pin the half 1.12.0 got wrong. The setting is about DISK, and the person who pressed
   * Run still gets their rows: the documents are held for the session and put back on every read
   * (`workspace/tabs/sessionResults.ts`). So each claim is asserted twice over — on `tab.get`, which is
   * what the result viewer reads and therefore what the grid shows, and on the raw `tab_results`
   * row, which is where the promise is actually kept.
   */
  describe('a connection with storeResultDocs off', () => {
    /** The row as SQLite holds it — the bytes, before anything puts the documents back. */
    function storedResultJSON(tabId: string): string {
      const row = app.sqlite
        .query('SELECT result FROM tab_results WHERE tab_id = ?')
        .get(tabId) as {
        result: string | null;
      } | null;
      return row?.result ?? '';
    }

    it('shows the documents of the query it has just run', async () => {
      const { result } = await runTab('db.items.find({}).toArray()', {
        connectionId: noDocsConnectionId
      });

      expect(docs(result)).toHaveLength(12);
      // And everything needed to redraw the tab around them.
      expect(result.collectionName).toBe('items');
      expect(result.executedAt).toBeDefined();
      expect(typeof result.executionTimeMs).toBe('number');
    });

    it('writes none of those documents to the tab row', async () => {
      const { tabId } = await runTab('db.items.find({}).toArray()', {
        connectionId: noDocsConnectionId
      });

      const stored = storedResultJSON(tabId);
      expect(stored).not.toContain('tag');
      expect(JSON.parse(stored).value).toBeUndefined();
      // The row still knows what the tab did, which is what makes it redrawable after a restart.
      expect(JSON.parse(stored).collectionName).toBe('items');
    });

    it('keeps the payload version on the stripped row', async () => {
      const { tabId } = await runTab('db.items.find({}).toArray()', {
        connectionId: noDocsConnectionId
      });
      expect(JSON.parse(storedResultJSON(tabId)).version).toBe(1);
    });

    it('holds them only until the tab closes', async () => {
      const { tabId } = await runTab('db.items.find({}).toArray()', {
        connectionId: noDocsConnectionId
      });
      expect(readSessionResult(tabId)).toBeDefined();

      await app.caller.tab.remove({ id: tabId });

      expect(readSessionResult(tabId)).toBeUndefined();
    });

    it('writes no query response to the operation log either', async () => {
      const { operationId } = await runTab('db.items.find({}).toArray()', {
        connectionId: noDocsConnectionId
      });

      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['query'],
        connectionId: noDocsConnectionId
      });
      const entry = logs.find((l) => l.requestPreview?.includes('db.items.find'));
      expect(entry).toBeDefined();

      // The list row holds no response, so the assertion reads the detail.
      const full = await app.caller.operationLogs.getActivity({ logId: entry!.logId });
      expect(full.response).toBeUndefined();
      expect(full.activity.capture.response).not.toBe('stored');
      // The query CODE is deliberately still stored: out of scope for this setting, and filed.
      expect(full.request?.text).toContain('db.items.find');
      expect(operationId).toBeDefined();
    });

    it('keeps printed output off disk too, because a printed document is still a document', async () => {
      const { tabId, result } = await runTab(
        'const doc = await db.collection("items").findOne({ tag: "even" });\nprintjson(doc);\nreturn 1',
        { connectionId: noDocsConnectionId }
      );

      // The user reads what they printed…
      expect(result.logs).toHaveLength(1);
      expect(result.logs?.[0]?.message).toContain('tag');
      // …and the row does not carry it, nor the document it quoted.
      expect(storedResultJSON(tabId)).not.toContain('tag');
      expect(JSON.parse(storedResultJSON(tabId)).logs).toBeUndefined();
    });

    it('leaves a connection that says nothing alone', async () => {
      // Absent means store, because that is what every release before this did.
      const { result } = await runTab('db.items.find({}).toArray()');
      expect(docs(result)).toHaveLength(12);
    });
  });
});
