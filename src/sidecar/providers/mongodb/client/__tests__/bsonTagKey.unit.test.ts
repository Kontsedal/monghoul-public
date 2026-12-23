import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { observeDocuments } from '@sidecar/databaseMap/scan/observations';
import {
  writeCSVFromIterable,
  writeJSONFromIterable
} from '@sidecar/dataTransfer/export/exportWriters';
import { serializeResultExact } from '@sidecar/platform/exactTypes';
import { BSON, EJSON, Long, ObjectId } from '@sidecar/providers/mongodb/client/bson';
import {
  bsonRoundTrip,
  bsonSize,
  isBsonValue,
  serializeEjson
} from '@sidecar/providers/mongodb/client/bsonTagKey';
import { mongoUtils } from '@sidecar/providers/mongodb/client/mongoSerialization';
import { promoteDocument } from '@sidecar/providers/mongodb/schema/schemaSampling';

/**
 * A document is a plain object whatever its keys. MongoDB stores a field named `_bsontype` or
 * `$oid` like any other, and each place that serializes a result, an export or a sample must give
 * it back as a document, never read it as a BSON value or fail on it.
 */

const OID_HEX = '64b7f0c2a1b2c3d4e5f60718';

/** Each key the bson library, Extended JSON, or the app reads as a type tag. */
const TAG_KEYS = [
  '_bsontype',
  '$oid',
  '$date',
  '$numberLong',
  '$numberDecimal',
  '$numberInt',
  '$numberDouble',
  '$binary',
  '$regularExpression',
  '$regex',
  '$timestamp',
  '$minKey',
  '$maxKey',
  '$symbol',
  '$code',
  '$dbPointer',
  '$undefined',
  '$uuid',
  '$ref',
  '__date',
  '__type'
];

/** For each key, a value that looks like the tag's own data and one that does not. */
const VALUES: unknown[] = [
  'ObjectId',
  OID_HEX,
  '2024-01-02T03:04:05Z',
  '42',
  1,
  { base64: 'AA==', subType: '00' },
  { pattern: 'a', options: 'i' },
  { t: 1, i: 2 },
  true,
  'not a value of any type'
];

/** Each tag key with each value: alone, with a sibling, nested, in an array. */
const documentsFor = (key: string): Record<string, unknown>[] =>
  VALUES.flatMap((value) => [
    { [key]: value },
    { [key]: value, x: 1 },
    { _id: 1, inner: { [key]: value } },
    { _id: 2, inner: { [key]: value, x: 1 } },
    { _id: 3, list: [{ [key]: value }, { [key]: value, x: 1 }] },
    { _id: 4, deep: { a: [{ b: { [key]: value } }] } }
  ]);

const ALL = TAG_KEYS.flatMap(documentsFor);

/** The relaxed text of a document of plain JSON values is the document itself. */
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('a result with a tag key comes back as the document it is', () => {
  it('through serializeResult, one document and a list', () => {
    for (const doc of ALL) {
      expect(mongoUtils.serializeResult(doc)).toEqual(asJson(doc));
    }
    expect(mongoUtils.serializeResult(ALL)).toEqual(asJson(ALL));
  });

  it('through serializeResultExact, read promoted and read raw', () => {
    for (const raw of [false, true]) {
      expect(serializeResultExact(ALL, raw).value).toEqual(asJson(ALL));
      for (const doc of ALL) expect(serializeResultExact([doc], raw).value).toEqual([asJson(doc)]);
    }
  });

  it('keeps the key order, the sibling fields and the real BSON values beside it', () => {
    const doc = {
      _id: new ObjectId(OID_HEX),
      _bsontype: 'Long',
      low: 1,
      high: 0,
      big: Long.fromString('9007199254740993'),
      when: new Date(Date.UTC(2024, 0, 2)),
      inner: { _bsontype: 'ObjectId', id: OID_HEX, _bsonty00: 'a name the copy skips' }
    };
    for (const raw of [false, true]) {
      const { value } = serializeResultExact([doc], raw) as { value: Record<string, unknown>[] };
      expect(Object.keys(value[0]!)).toEqual(Object.keys(doc));
      expect(value[0]).toEqual({
        _id: { $oid: OID_HEX },
        _bsontype: 'Long',
        low: 1,
        high: 0,
        big: { $numberLong: '9007199254740993' },
        when: { $date: '2024-01-02T00:00:00Z' },
        inner: { _bsontype: 'ObjectId', id: OID_HEX, _bsonty00: 'a name the copy skips' }
      });
    }
  });

  it('marks a one-key $ sub-document and nothing for a _bsontype one', () => {
    const { exactTypes } = serializeResultExact([
      { a: { $oid: OID_HEX }, b: { _bsontype: 'ObjectId' }, c: { $oid: 'zz', x: 1 } }
    ]);
    expect(exactTypes).toEqual([{ path: [0, 'a'], type: 'literalKey' }]);
  });

  it('serializes an object a script built in its own realm', () => {
    const built = runInNewContext('({ _bsontype: "ObjectId", inner: { _bsontype: 7, x: [1] } })');
    expect(mongoUtils.serializeResult(built)).toEqual({
      _bsontype: 'ObjectId',
      inner: { _bsontype: 7, x: [1] }
    });
  });

  it('still answers a bare acknowledgement for a value it cannot represent', () => {
    const cycle: Record<string, unknown> = { _bsontype: 'ObjectId' };
    cycle['self'] = cycle;
    expect(mongoUtils.serializeResult(cycle)).toEqual({ ok: 1 });
  });
});

describe('the helpers', () => {
  it('knows a BSON value by its class, not by a _bsontype key', () => {
    expect(isBsonValue(new ObjectId(OID_HEX))).toBe(true);
    expect(isBsonValue(Long.fromNumber(1))).toBe(true);
    expect(isBsonValue({ _bsontype: 'ObjectId' })).toBe(false);
    expect(isBsonValue(runInNewContext('({ _bsontype: "Long" })'))).toBe(false);
  });

  it('serializes canonical and relaxed alike', () => {
    const doc = { _bsontype: 'Int32', n: 1, l: Long.fromNumber(2) };
    expect(serializeEjson(doc, { relaxed: false })).toEqual({
      _bsontype: 'Int32',
      n: { $numberInt: '1' },
      l: { $numberLong: '2' }
    });
  });

  it('round-trips a document through BSON and sizes it exactly', () => {
    const doc = { _bsontype: 'ObjectId', x: 1, inner: { _bsontype: 'Long', low: 1 } };
    expect(bsonRoundTrip(doc)).toEqual(doc);
    const sameLength = { _bsontypX: 'ObjectId', x: 1, inner: { _bsontypX: 'Long', low: 1 } };
    expect(bsonSize(doc)).toBe(BSON.calculateObjectSize(sameLength));
  });

  it('passes an error that has nothing to do with the key', () => {
    expect(() => serializeEjson({ m: new Map([[1, 2]]) }, { relaxed: true })).toThrow();
  });
});

describe('an export writes a tag-key document as a document', () => {
  const withDir = async (run: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'tag-key-'));
    try {
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('in Extended JSON, relaxed and canonical', async () => {
    await withDir(async (dir) => {
      for (const ejsonMode of ['relaxed', 'canonical'] as const) {
        const filePath = join(dir, `${ejsonMode}.json`);
        const docs = [{ _id: 1, _bsontype: 'ObjectId', inner: { _bsontype: 'Long', x: 'y' } }];
        const { documentCount } = await writeJSONFromIterable(docs, { filePath, ejsonMode });
        expect(documentCount).toBe(1);
        const written = JSON.parse(readFileSync(filePath, 'utf8'));
        expect(written).toEqual(
          ejsonMode === 'relaxed'
            ? docs
            : [{ _id: { $numberInt: '1' }, _bsontype: 'ObjectId', inner: docs[0]!.inner }]
        );
        expect(EJSON.parse(JSON.stringify(written[0]))).toEqual(docs[0]!);
      }
    });
  });

  it('in CSV, as columns rather than a value named [object Object]', async () => {
    await withDir(async (dir) => {
      const filePath = join(dir, 'out.csv');
      await writeCSVFromIterable(
        [
          {
            _id: 1,
            a: { _bsontype: 'ObjectId', x: 1 },
            oid: new ObjectId(OID_HEX)
          }
        ],
        { filePath, csvBom: false }
      );
      const text = readFileSync(filePath, 'utf8');
      expect(text).not.toContain('[object Object]');
      expect(text.split(/\r?\n/)[0]).toBe('_id,a._bsontype,a.x,oid');
      expect(text).toContain(`1,ObjectId,1,${OID_HEX}`);
    });
  });
});

describe('a sample with a tag-key document', () => {
  it('promotes it and measures it', () => {
    const doc = { _id: 1, _bsontype: 'ObjectId', inner: { _bsontype: 'Long', x: 'y' } };
    expect(promoteDocument(doc)).toEqual(doc);
    const observed = observeDocuments([doc]);
    expect(observed.fields['inner._bsontype']).toBeDefined();
  });
});
