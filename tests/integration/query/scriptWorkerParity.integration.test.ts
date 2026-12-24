import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { MongoClient } from 'mongodb';

/**
 * A script in its own worker answers what it answered in the sidecar's realm: its value, its error
 * text, and what it wrote. `IN_REALM` is what each case answered there, read before that path was
 * removed, except one case marked in it. Against the MongoDB fixture.
 */

const URI = process.env['MONGODB_PLAIN'] ?? 'mongodb://localhost:27025';
const DB = 'monghoul_script_worker_parity';
let client: MongoClient;

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection<{ _id: number; n: number; tag: string }>('items')
    .insertMany(
      Array.from({ length: 12 }, (_, i) => ({ _id: i, n: i, tag: i % 2 ? 'odd' : 'even' }))
    );
});

afterAll(async () => {
  await stopWarmScriptWorker();
  await client.db(DB).dropDatabase();
  await client.close();
});

const OUT = "'$' + 'out'";

async function run(text: string, protect = false) {
  await client.db(DB).collection('scratch').deleteMany({});
  const input: MongoKernelInput = {
    client,
    database: DB,
    text,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
    deadlineAt: Date.now() + 20_000,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'parity',
      writeProtection: protect ? { enabled: true } : undefined,
      bypassWriteProtection: false
    },
    resultLimit: 100,
    autoExplain: false
  };
  const outcome = await runMongoKernel(input);
  const stored = await client
    .db(DB)
    .collection('scratch')
    .find({}, { projection: { _id: 0 } })
    .toArray();
  return outcome.status === 'success'
    ? {
        status: outcome.status,
        value: outcome.value,
        stored,
        refused: outcome.observations.refusedWrite
      }
    : {
        status: outcome.status,
        message: outcome.message,
        stored,
        refused: outcome.observations.refusedWrite
      };
}

const CASES: Array<[string, string, boolean?]> = [
  ['a returned cursor', "db.items.find({ tag: 'odd' }).sort({ n: -1 }).limit(3)"],
  ['a toArray with a map', 'db.items.find().map((d) => d.n * 2).toArray()'],
  [
    'for await and print',
    "let s = 0; for await (const d of db.items.find()) s += d.n; print('sum', s); return s"
  ],
  [
    'forEach that stops early',
    'const seen = []; await db.items.find().forEach((d) => { seen.push(d.n); return d.n < 3; }); return seen'
  ],
  [
    'a shell projection, caught at the call',
    'try { db.items.find({}, { n: 1 }) } catch (e) { return e.message }'
  ],
  ['a shell projection in findOne', 'await db.items.findOne({}, { n: 1 })'],
  [
    'a bulk builder and its result methods',
    'const b = db.scratch.initializeOrderedBulkOp(); b.insert({ a: 1 }); b.find({ a: 1 }).updateOne({ $set: { b: 2 } }); const r = await b.execute(); return [r.isOk(), r.insertedCount, r.modifiedCount, r.getRawResponse().nInserted, r.hasWriteErrors(), r.getWriteErrorCount()]'
  ],
  [
    'a duplicate key and its error fields',
    'try { await db.scratch.insertMany([{ _id: 1 }, { _id: 1 }]) } catch (e) { return [e.code, e.name, e.writeErrors?.length ?? null, typeof e.message] }'
  ],
  [
    'a $where given as a function',
    'db.items.find({ $where: function () { return this.n > 9 } }).toArray()'
  ],
  ['a syntax error', 'db.items.find({'],
  ['a method that is not there', 'db.items.notAMethod()'],
  [
    'a refused write stage the script never reads',
    `db.items.aggregate([{ [${OUT}]: 'copy' }]); 'went on'`,
    true
  ],
  [
    'a refused write stage the script catches',
    `try { await db.items.aggregate([{ [${OUT}]: 'copy' }]).toArray() } catch (e) { return 'caught: ' + e.message }`,
    true
  ],
  ['a refused insert', 'await db.scratch.insertOne({ a: 1 })', true],
  ['a Long the script built', "return { big: NumberLong('9223372036854775807'), d: Double(2) }"],
  [
    'a stream with a transform',
    'const out = []; for await (const x of db.items.find().limit(2).stream({ transform: (d) => d.n })) out.push(x); return out'
  ]
];

/** What each case answered when scripts ran in the sidecar's realm, before the worker. */
const IN_REALM: Record<string, unknown> = {
  'a returned cursor': {
    status: 'success',
    value: [
      {
        _id: 11,
        n: 11,
        tag: 'odd'
      },
      {
        _id: 9,
        n: 9,
        tag: 'odd'
      },
      {
        _id: 7,
        n: 7,
        tag: 'odd'
      }
    ],
    stored: [],
    refused: false
  },
  'a toArray with a map': {
    status: 'success',
    value: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22],
    stored: [],
    refused: false
  },
  'for await and print': {
    status: 'success',
    value: 66,
    stored: [],
    refused: false
  },
  'forEach that stops early': {
    status: 'success',
    value: [0, 1, 2, 3],
    stored: [],
    refused: false
  },
  'a shell projection, caught at the call': {
    status: 'success',
    value:
      'find(filter, projection) is mongo shell syntax; this editor runs the Node driver, where the second argument is an options bag and a projection there is ignored. Use .project({ n: 1 }) on the cursor, or { projection: { n: 1 } } as the second argument.',
    stored: [],
    refused: false
  },
  'a shell projection in findOne': {
    status: 'error',
    message:
      'findOne(filter, projection) is mongo shell syntax; this editor runs the Node driver, where the second argument is an options bag and a projection there is ignored. Use { projection: { n: 1 } } as the second argument.',
    stored: [],
    refused: false
  },
  'a bulk builder and its result methods': {
    status: 'success',
    value: [true, 1, 1, 1, false, 0],
    stored: [
      {
        a: 1,
        b: 2
      }
    ],
    refused: false
  },
  'a duplicate key and its error fields': {
    status: 'success',
    value: [11000, 'MongoBulkWriteError', 1, 'string'],
    stored: [{}],
    refused: false
  },
  // The one case that answers differently on purpose. In the sidecar the driver left the function
  // out, so the filter was empty and matched every document. Now the function crosses as a Code.
  'a $where given as a function': {
    status: 'success',
    value: [
      { _id: 10, n: 10, tag: 'even' },
      { _id: 11, n: 11, tag: 'odd' }
    ],
    stored: [],
    refused: false
  },
  'a syntax error': {
    status: 'error',
    message: 'Unexpected end of script',
    stored: [],
    refused: false
  },
  'a method that is not there': {
    status: 'error',
    message:
      "db.items.notAMethod is not a function. (In 'db.items.notAMethod()', 'db.items.notAMethod' is undefined)",
    stored: [],
    refused: false
  },
  'a refused write stage the script never reads': {
    status: 'error',
    message:
      'Write protection blocked: aggregation with a $out stage into "monghoul_script_worker_parity.copy" on "monghoul_script_worker_parity.copy". Connection "parity" is write-protected.',
    stored: [],
    refused: true
  },
  'a refused write stage the script catches': {
    status: 'success',
    value:
      'caught: Write protection blocked: aggregation with a $out stage into "monghoul_script_worker_parity.copy" on "monghoul_script_worker_parity.copy". Connection "parity" is write-protected.',
    stored: [],
    refused: true
  },
  'a refused insert': {
    status: 'error',
    message:
      'Write protection blocked: insertOne on "monghoul_script_worker_parity.scratch". Connection "parity" is write-protected.',
    stored: [],
    refused: true
  },
  'a Long the script built': {
    status: 'success',
    value: {
      big: 9223372036854776000,
      d: 2
    },
    stored: [],
    refused: false
  },
  'a stream with a transform': {
    status: 'success',
    value: [
      {
        _id: 0,
        n: 0,
        tag: 'even'
      },
      {
        _id: 1,
        n: 1,
        tag: 'odd'
      }
    ],
    stored: [],
    refused: false
  }
};

describe('a script in its worker answers as scripts did in the sidecar', () => {
  for (const [label, text, protect] of CASES) {
    it(label, async () => {
      expect(await run(text, protect)).toEqual(IN_REALM[label] as never);
    }, 30_000);
  }
});
