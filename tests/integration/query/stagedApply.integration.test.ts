import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { STALE_REVISION, writeConfirmationDigest } from '@shared/writeConfirmation';
import { checkWriteProtection } from '@shared/writeProtection';
import { activityRows } from '@tests/helpers/app/activityRows';
import { dockerExec, isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import {
  Binary,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  UUID
} from 'mongodb';
// The renderer's own modules, by a relative path: bun does not resolve `@renderer`, and every
// module on this path imports only relative files and `@shared`, so the test runs the code the
// renderer runs and no copy of it.
import { indexExactTypes } from '../../../src/renderer/results/values/exactTypeIndex';
import {
  createMongoDraft,
  type FieldChange,
  type MongoEditDraft,
  type MongoStaged,
  orderedChanges,
  readValueAt,
  stageDeletes,
  stageFieldEdit
} from '../../../src/renderer/results/values/mongoEditDraft';
import {
  type ChangeOutcome,
  CONFLICT_TEXT,
  NOT_SENT_TEXT,
  parseApplyAnswer,
  stagedApplyScript
} from '../../../src/renderer/results/values/stagedApplyCodegen';

/**
 * The staged apply of MongoDB result edits against a real server, through the real
 * `tab.executeGenerated`. The rows are read by a real run, the draft stages the changes from that
 * read, and the script the renderer builds goes through the procedure. Each case asks one thing of
 * the filter: does it match the document as stored, and not a document another client changed
 * since the read?
 *
 * It runs on the plain server and on the one-member replica set, each skipped when its container
 * is down.
 */

const DB = 'monghoul_staged_apply_test';
const COLLECTION = 'cases';

const TARGETS = [
  {
    name: 'plain',
    port: TEST_PORTS.MONGODB_PLAIN,
    container: 'monghoul-test-plain',
    uri: `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`,
    insideUri: 'mongodb://localhost:27017'
  },
  {
    name: 'replica set',
    port: TEST_PORTS.MONGODB_REPLICA,
    container: 'monghoul-test-replica',
    uri: `mongodb://repluser:replpass@localhost:${TEST_PORTS.MONGODB_REPLICA}/?authSource=admin&directConnection=true`,
    insideUri: 'mongodb://repluser:replpass@localhost:27017/?authSource=admin&directConnection=true'
  }
];

const WRITTEN: FieldChange['after'] = { value: 'written', type: 'string' };

/**
 * One old value: the document's fields, the path the edit names, and what another client writes
 * to the changed copy after the read. `exact: false` pins a known limit of `oldValueFilter`: the
 * changed copy still matches.
 */
interface Case {
  name: string;
  fields: Record<string, unknown>;
  editPath: string;
  change: Record<string, unknown>;
  exact?: false;
}

const BYTES = new Uint8Array([1, 2, 3, 250]);
const UUID_TEXT = '12345678-1234-4234-9234-123456789012';

const CASES: Case[] = [
  { name: 'string', fields: { v: 'A1' }, editPath: 'v', change: { $set: { v: ['A1'] } } },
  { name: 'empty string', fields: { v: '' }, editPath: 'v', change: { $set: { v: [''] } } },
  { name: 'boolean', fields: { v: false }, editPath: 'v', change: { $set: { v: [false] } } },
  { name: 'null', fields: { v: null }, editPath: 'v', change: { $set: { v: [null] } } },
  { name: 'absent', fields: {}, editPath: 'v', change: { $set: { v: null } } },
  {
    name: 'int32',
    fields: { v: new Int32(5) },
    editPath: 'v',
    change: { $set: { v: Decimal128.fromString('5') } }
  },
  {
    name: 'small long',
    fields: { v: Long.fromNumber(5) },
    editPath: 'v',
    change: { $set: { v: new Int32(5) } }
  },
  {
    name: 'long past 2^53',
    fields: { v: Long.fromString('9007199254740993') },
    editPath: 'v',
    change: { $set: { v: Long.fromString('9007199254740992') } }
  },
  {
    name: 'whole-number double',
    fields: { v: new Double(5) },
    editPath: 'v',
    change: { $set: { v: new Int32(5) } }
  },
  {
    name: 'fraction',
    fields: { v: new Double(2.5) },
    editPath: 'v',
    change: { $set: { v: Decimal128.fromString('2.5') } }
  },
  {
    name: 'NaN',
    fields: { v: new Double(Number.NaN) },
    editPath: 'v',
    change: { $set: { v: Decimal128.fromString('NaN') } }
  },
  {
    name: 'infinity',
    fields: { v: new Double(Number.POSITIVE_INFINITY) },
    editPath: 'v',
    change: { $set: { v: Decimal128.fromString('Infinity') } }
  },
  {
    name: 'decimal',
    fields: { v: Decimal128.fromString('1.10') },
    editPath: 'v',
    change: { $set: { v: new Double(1.1) } }
  },
  {
    name: 'date',
    fields: { v: new Date('2024-01-01T00:00:00.123Z') },
    editPath: 'v',
    change: { $set: { v: new Date('2024-01-01T00:00:00.124Z') } }
  },
  {
    name: 'date before 1970',
    fields: { v: new Date(-1000) },
    editPath: 'v',
    change: { $set: { v: new Date(-999) } }
  },
  {
    name: 'ObjectId',
    fields: { v: new ObjectId('507f1f77bcf86cd799439011') },
    editPath: 'v',
    change: { $set: { v: '507f1f77bcf86cd799439011' } }
  },
  {
    name: 'UUID',
    fields: { v: new UUID(UUID_TEXT) },
    editPath: 'v',
    change: { $set: { v: new Binary(new UUID(UUID_TEXT).buffer, 0) } }
  },
  {
    name: 'binary',
    fields: { v: new Binary(BYTES, 0) },
    editPath: 'v',
    change: { $set: { v: new Binary(BYTES, 0x80) } }
  },
  {
    name: 'timestamp',
    fields: { v: new Timestamp({ t: 1700000000, i: 1 }) },
    editPath: 'v',
    change: { $set: { v: new Timestamp({ t: 1700000000, i: 2 }) } }
  },
  {
    name: 'regex',
    fields: { v: new BSONRegExp('a.c', 'i') },
    editPath: 'v',
    change: { $set: { v: new BSONRegExp('a.c', '') } }
  },
  {
    name: 'regex as a string',
    fields: { v: 'a.c' },
    editPath: 'v',
    change: { $set: { v: 'abc' } }
  },
  {
    name: 'MinKey',
    fields: { v: new MinKey() },
    editPath: 'v',
    change: { $set: { v: new MaxKey() } }
  },
  {
    name: 'MaxKey',
    fields: { v: new MaxKey() },
    editPath: 'v',
    change: { $set: { v: new MinKey() } }
  },
  {
    name: 'a field inside an array',
    fields: { items: [{ sku: 'A1' }, { sku: 'B' }] },
    editPath: 'items[0].sku',
    change: { $set: { items: [{ sku: 'B' }, { sku: 'A1' }] } }
  },
  {
    name: 'a nested field',
    fields: { meta: { tier: 'gold' } },
    editPath: 'meta.tier',
    change: { $set: { 'meta.tier': ['gold'] } }
  },
  // The known limits: the changed copy is one the filter cannot tell from the value as read.
  {
    name: 'negative zero, then 0',
    fields: { v: new Double(-0) },
    editPath: 'v',
    change: { $set: { v: new Double(0) } },
    exact: false
  },
  {
    name: 'decimal 1.10, then 1.1',
    fields: { v: Decimal128.fromString('1.10') },
    editPath: 'v',
    change: { $set: { v: Decimal128.fromString('1.1') } },
    exact: false
  },
  {
    name: 'int32, then a double',
    fields: { v: new Int32(5) },
    editPath: 'v',
    change: { $set: { v: new Double(5) } },
    exact: false
  }
];

const staged = (result: MongoStaged): MongoEditDraft => {
  if (!result.ok) throw new Error(result.reason);
  return result.draft;
};

for (const target of TARGETS) {
  const up = await isServiceUp(target.port);

  describe.skipIf(!up)(`staged apply on the ${target.name} server`, () => {
    let app: TestApp;
    let mongo: MongoClient;
    let connectionId: string;
    let protectedId: string;
    let counter = 0;

    const collection = () => mongo.db(DB).collection(COLLECTION);

    beforeAll(async () => {
      mongo = new MongoClient(target.uri, { serverSelectionTimeoutMS: 5000 });
      await mongo.connect();
      await mongo
        .db(DB)
        .dropDatabase()
        .catch(() => {});
      app = await createTestApp(`staged-apply-${target.port}`);
      connectionId = seedConnection(app, { name: `staged-${target.port}`, uri: target.uri });
      protectedId = seedConnection(app, {
        name: `staged-protected-${target.port}`,
        uri: target.uri,
        writeProtection: { enabled: true }
      });
    });

    afterAll(async () => {
      await app?.cleanup();
      await mongo
        ?.db(DB)
        .dropDatabase()
        .catch(() => {});
      await mongo?.close();
    });

    /** Runs `code` in a query tab, as the user's Run does, and answers the stored result. */
    async function read(code: string) {
      counter += 1;
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code,
        title: `read-${counter}`,
        panelId: app.defaultPanelId
      });
      await app.caller.tab.execute({
        id: tab.id,
        operationId: `op-staged-${target.port}-${counter}`
      });
      const after = (await app.caller.tab.get({ id: tab.id })) as {
        result?: {
          value?: unknown;
          error?: string;
          exactTypes?: Parameters<typeof indexExactTypes>[1];
          exactTypesTruncated?: boolean;
        };
      };
      const result = after.result ?? {};
      expect(result.error).toBeUndefined();
      indexExactTypes(result.value, result.exactTypes, result.exactTypesTruncated === true);
      return result.value as Record<string, unknown>[];
    }

    /** Sends the draft's script through `tab.executeGenerated`, confirmed when `confirmed`. */
    async function apply(
      draft: MongoEditDraft,
      options: { connectionId?: string; confirmed?: boolean } = {}
    ): Promise<{ outcomes: ChangeOutcome[]; code: string; error?: string }> {
      const changes = orderedChanges(draft);
      const code = stagedApplyScript(COLLECTION, changes);
      const on = options.connectionId ?? connectionId;
      const confirmedWrite = options.confirmed
        ? {
            digest: await writeConfirmationDigest({
              connectionId: on,
              configRevision: 1,
              database: DB,
              code
            })
          }
        : undefined;
      const answer = await app.caller.tab.executeGenerated({
        connectionId: on,
        dbName: DB,
        code,
        configRevision: 1,
        ...(confirmedWrite ? { confirmedWrite } : {})
      });
      return {
        outcomes: parseApplyAnswer(answer, changes.length),
        code,
        ...(answer.error ? { error: answer.error } : {})
      };
    }

    const newDraft = () =>
      createMongoDraft({
        generation: 'g',
        connectionId,
        dbName: DB,
        collection: COLLECTION,
        configRevision: 1
      });

    it('matches each old value as stored, and not a copy another client changed', async () => {
      await collection().deleteMany({});
      await collection().insertMany(
        CASES.flatMap((c) => [
          { _id: `m-${c.name}`, ...c.fields },
          { _id: `c-${c.name}`, ...c.fields }
        ]) as never[]
      );
      // BSON undefined: no driver writes it, so mongoimport writes it from Extended JSON.
      const undefinedDocs = ['m-undefined', 'c-undefined']
        .map((id) => JSON.stringify({ _id: id, v: { $undefined: true } }))
        .join('\n');
      const encoded = Buffer.from(`${undefinedDocs}\n`).toString('base64');
      dockerExec(target.container, [
        'sh',
        '-c',
        `echo ${encoded} | base64 -d | mongoimport --uri '${target.insideUri}' --db ${DB} --collection ${COLLECTION} --quiet`
      ]);
      const allCases: Case[] = [
        ...CASES,
        { name: 'undefined', fields: {}, editPath: 'v', change: { $set: { v: null } } }
      ];

      const rows = await read(`db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
      let draft = newDraft();
      for (const c of allCases) {
        for (const id of [`m-${c.name}`, `c-${c.name}`]) {
          const index = rows.findIndex((row) => row['_id'] === id);
          expect(index).toBeGreaterThanOrEqual(0);
          draft = staged(
            stageFieldEdit(draft, {
              documentId: id,
              editPath: c.editPath,
              before: readValueAt(rows, index, c.editPath),
              after: WRITTEN
            })
          );
        }
      }
      // The result's text leaves the undefined field out; its mark names it, and the read is null
      // with the mark. Copy Document drops such a field.
      const undefinedRow = rows.findIndex((row) => row['_id'] === 'm-undefined');
      expect(rows[undefinedRow]?.['_id']).toBe('m-undefined');
      expect(rows[undefinedRow]?.['v']).toBeUndefined();
      expect(readValueAt(rows, undefinedRow, 'v')).toMatchObject({
        value: null,
        mark: { type: 'undefined' }
      });

      // Another client changes each `c-` copy after the read.
      for (const c of allCases)
        await collection().updateOne({ _id: `c-${c.name}` as never }, c.change);

      const { outcomes, error } = await apply(draft);
      expect(error).toBeUndefined();
      const byId = new Map(
        orderedChanges(draft).map((change, i) => [change.documentId as string, outcomes[i]])
      );
      const pathOf = (c: Case) => c.editPath.replace(/\[(\d+)\]/g, '.$1');
      for (const c of allCases) {
        const label = `${target.name}: ${c.name}`;
        expect([label, byId.get(`m-${c.name}`)]).toEqual([label, { status: 'applied' }]);
        const stored = await collection().findOne({ _id: `m-${c.name}` as never });
        expect([label, readPath(stored, pathOf(c))]).toEqual([label, 'written']);
        const changed = await collection().findOne({ _id: `c-${c.name}` as never });
        if (c.exact === false) {
          expect([label, byId.get(`c-${c.name}`)]).toEqual([label, { status: 'applied' }]);
        } else {
          expect([label, byId.get(`c-${c.name}`)]).toEqual([
            label,
            { status: 'notApplied', reason: CONFLICT_TEXT }
          ]);
          expect([label, readPath(changed, pathOf(c))]).not.toEqual([label, 'written']);
        }
      }
    });

    it('a delete counts 1, a gone document counts 0, and the stop after an E11000 writes nothing later', async () => {
      await collection().deleteMany({});
      await collection()
        .dropIndexes()
        .catch(() => {});
      await collection().createIndex({ email: 1 }, { unique: true });
      await collection().insertMany([
        { _id: 'd-1' as never, email: 'one@x' },
        { _id: 'd-2' as never, email: 'two@x' },
        { _id: 'u-1' as never, email: 'three@x' },
        { _id: 'u-2' as never, email: 'four@x' },
        { _id: 'u-3' as never, email: 'five@x' }
      ]);
      const rows = await read(`db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
      const at = (id: string) => rows.findIndex((row) => row['_id'] === id);
      let draft = newDraft();
      draft = staged(stageDeletes(draft, [rows[at('d-1')]!, rows[at('d-2')]!]));
      const email = (id: string, to: string) =>
        stageFieldEdit(draft, {
          documentId: id,
          editPath: 'email',
          before: readValueAt(rows, at(id), 'email'),
          after: { value: to, type: 'string' }
        });
      draft = staged(email('u-1', 'renamed@x'));
      // u-2 takes an address u-3 holds: E11000.
      draft = staged(email('u-2', 'five@x'));
      draft = staged(email('u-3', 'later@x'));
      // d-2 is gone before the apply.
      await collection().deleteOne({ _id: 'd-2' as never });

      const { outcomes } = await apply(draft);
      expect(outcomes.slice(0, 3)).toEqual([
        { status: 'applied' },
        { status: 'notApplied', reason: CONFLICT_TEXT },
        { status: 'applied' }
      ]);
      expect(outcomes[3]?.status).toBe('notApplied');
      expect((outcomes[3] as { reason: string }).reason).toContain('E11000');
      expect(outcomes[4]).toEqual({ status: 'notApplied', reason: NOT_SENT_TEXT });
      expect(await collection().countDocuments({ _id: 'd-1' as never })).toBe(0);
      expect((await collection().findOne({ _id: 'u-1' as never }))?.['email']).toBe('renamed@x');
      expect((await collection().findOne({ _id: 'u-2' as never }))?.['email']).toBe('four@x');
      expect((await collection().findOne({ _id: 'u-3' as never }))?.['email']).toBe('five@x');
      await collection().dropIndexes();
    });

    it('a write-protected connection applies only with the digest of the script', async () => {
      await collection().deleteMany({});
      await collection().insertOne({ _id: 'p-1' as never, v: 'A' });
      const rows = await read(`db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
      const draft = staged(
        stageFieldEdit(newDraft(), {
          documentId: 'p-1',
          editPath: 'v',
          before: readValueAt(rows, 0, 'v'),
          after: { value: 'B', type: 'string' }
        })
      );
      const blocked = await apply(draft, { connectionId: protectedId });
      expect(blocked.error).toContain('Write protection blocked');
      expect(blocked.outcomes).toEqual([{ status: 'notApplied', reason: blocked.error! }]);
      expect((await collection().findOne({ _id: 'p-1' as never }))?.['v']).toBe('A');

      const allowed = await apply(draft, { connectionId: protectedId, confirmed: true });
      expect(allowed.outcomes).toEqual([{ status: 'applied' }]);
      expect((await collection().findOne({ _id: 'p-1' as never }))?.['v']).toBe('B');
    });

    it('a stale revision applies nothing', async () => {
      const draft = staged(
        stageFieldEdit(newDraft(), {
          documentId: 'p-1',
          editPath: 'v',
          before: { kind: 'value', value: 'B' },
          after: { value: 'C', type: 'string' }
        })
      );
      const code = stagedApplyScript(COLLECTION, orderedChanges(draft));
      const answer = await app.caller.tab.executeGenerated({
        connectionId,
        dbName: DB,
        code,
        configRevision: 2
      });
      expect(parseApplyAnswer(answer, 1)).toEqual([
        { status: 'notApplied', reason: STALE_REVISION }
      ]);
      expect((await collection().findOne({ _id: 'p-1' as never }))?.['v']).toBe('B');
    });

    it('writes one Operation Logs row for the whole apply', async () => {
      await collection().deleteMany({});
      await collection().insertMany([
        { _id: 'l-1' as never, v: 1 },
        { _id: 'l-2' as never, v: 2 }
      ]);
      const rows = await read(`db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
      let draft = newDraft();
      for (const [index, row] of rows.entries()) {
        draft = staged(
          stageFieldEdit(draft, {
            documentId: row['_id'],
            editPath: 'v',
            before: readValueAt(rows, index, 'v'),
            after: { value: 10 + index, type: 'int32' }
          })
        );
      }
      const before = await activityRows(app.caller.operationLogs, {
        categories: ['mutation'],
        connectionId
      });
      const { outcomes, code } = await apply(draft);
      expect(outcomes).toEqual([{ status: 'applied' }, { status: 'applied' }]);
      const after = await activityRows(app.caller.operationLogs, {
        categories: ['mutation'],
        connectionId
      });
      expect(after.length).toBe(before.length + 1);
      expect(after[0]?.requestPreview).toBe(code.slice(0, after[0]?.requestPreview?.length));
    });

    it('takes a script of 100 changes at the size limits (the numbers are printed)', async () => {
      await collection().deleteMany({});
      const old = 'o'.repeat(1024);
      await collection().insertMany(
        Array.from({ length: 100 }, (_, n) => ({ _id: n as never, v: old }))
      );
      const rows = await read(`db.collection('${COLLECTION}').find({}).sort({ _id: 1 })`);
      // Four values of near 1 MiB and 96 of 1 KiB: with the 100 old values of 1 KiB, the draft
      // holds 4 192 704 bytes of the 4 194 304 it takes.
      const big = 'x'.repeat(998_000);
      const small = 'y'.repeat(1024);
      let draft = newDraft();
      for (const [index, row] of rows.entries()) {
        draft = staged(
          stageFieldEdit(draft, {
            documentId: row['_id'],
            editPath: 'v',
            before: readValueAt(rows, index, 'v'),
            after: { value: index < 4 ? big : small, type: 'string' }
          })
        );
      }
      const code = stagedApplyScript(COLLECTION, orderedChanges(draft));
      const scanStart = performance.now();
      const ops = checkWriteProtection({ enabled: true }, DB, code);
      const scanMs = performance.now() - scanStart;
      const digestStart = performance.now();
      await writeConfirmationDigest({
        connectionId: protectedId,
        configRevision: 1,
        database: DB,
        code
      });
      const digestMs = performance.now() - digestStart;
      const body = JSON.stringify({
        connectionId: protectedId,
        dbName: DB,
        code,
        configRevision: 1
      });
      const applyStart = performance.now();
      const { outcomes } = await apply(draft, { connectionId: protectedId, confirmed: true });
      const applyMs = performance.now() - applyStart;
      expect(ops).toEqual(['updateOne']);
      expect(outcomes.every((outcome) => outcome.status === 'applied')).toBe(true);
      expect(outcomes).toHaveLength(100);
      const logged = (
        await activityRows(app.caller.operationLogs, {
          categories: ['mutation'],
          connectionId: protectedId
        })
      )[0];
      const stored = logged
        ? ((await app.caller.operationLogs.getActivity({ logId: logged.logId })) as {
            request?: { text?: string };
          })
        : undefined;
      console.log(
        `[staged apply ${target.name}] script ${code.length} chars, ${Buffer.byteLength(code)} bytes; ` +
          `tRPC body ${Buffer.byteLength(body)} bytes; scan ${scanMs.toFixed(1)} ms; ` +
          `digest ${digestMs.toFixed(1)} ms; apply ${applyMs.toFixed(0)} ms; ` +
          `log row request ${stored?.request?.text?.length ?? 'not read'} chars`
      );
    });
  });
}

/** The value at a dot path of a stored document, an array index included. */
function readPath(document: unknown, path: string): unknown {
  let current: unknown = document;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}
