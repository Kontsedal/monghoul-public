import { describe, expect, it } from 'bun:test';
import { parseImportedEJSON } from '@sidecar/dataTransfer/import/ejsonImport';
import {
  Decimal128,
  Double,
  EJSON,
  Int32,
  Long,
  ObjectId
} from '@sidecar/providers/mongodb/client/bson';

/**
 * The import parse. Its job is to keep a `$numberLong` while leaving every other number exactly as
 * a relaxed-mode parse leaves it, so the cases come in two halves: the value that would be lost,
 * and a parity sweep proving nothing else moves.
 */
describe('parseImportedEJSON', () => {
  const parse = (json: string) => parseImportedEJSON(json) as any;

  describe('the loss it exists to stop', () => {
    it('keeps a $numberLong above 2^53 exact', () => {
      // A relaxed parse turns it into 9007199254740992: off by one, silently.
      const { a } = parse('{"a": {"$numberLong": "9007199254740993"}}');

      expect(a).toBeInstanceOf(Long);
      expect((a as Long).toString()).toBe('9007199254740993');
      expect(EJSON.parse('{"a": {"$numberLong": "9007199254740993"}}')).toEqual({
        a: 9007199254740992
      });
    });

    it('keeps Long.MAX_VALUE and a large negative', () => {
      expect(parse('{"a": {"$numberLong": "9223372036854775807"}}').a.toString()).toBe(
        '9223372036854775807'
      );
      expect(parse('{"a": {"$numberLong": "-9223372036854775808"}}').a.toString()).toBe(
        '-9223372036854775808'
      );
    });

    /**
     * The file asked for int64, and `mongodump` writes int64 fields this way. This does not make
     * Monghoul's own export and import round trip lossless: a relaxed export is lossy for int64 by
     * spec and is the default. See the header of `ejsonImport.ts`.
     */
    it('keeps a SMALL $numberLong as a Long rather than widening it to a double', () => {
      expect(parse('{"a": {"$numberLong": "42"}}').a).toBeInstanceOf(Long);
    });

    it('reaches one nested inside an object and an array', () => {
      const doc = parse(
        '{"o": {"deep": {"$numberLong": "9007199254740993"}}, "arr": [1, {"$numberLong": "9007199254740993"}]}'
      );

      expect(doc.o.deep.toString()).toBe('9007199254740993');
      expect(doc.arr[1].toString()).toBe('9007199254740993');
      // The plain number beside it is untouched — the unwrap does not spread Long across the array.
      expect(doc.arr[0]).toBe(1);
      expect(typeof doc.arr[0]).toBe('number');
    });
  });

  describe('parity with the relaxed parse it replaced', () => {
    /**
     * The parity that matters: a document with no `$numberLong` must come out identical, because
     * canonical mode would otherwise turn every `1` into an `Int32` and change what an ordinary
     * JSON import stores. Compared against `EJSON.parse` itself rather than against a hand-written
     * expectation, so the assertion cannot drift from the thing it claims parity with.
     */
    it('matches EJSON.parse exactly for a document with no $numberLong', () => {
      // Written as raw JSON rather than through `JSON.stringify`, so `unquotedBig` can be an
      // unquoted 17-digit number — lossy in BOTH modes, which is JSON's own limit and not
      // something either parse can recover. A JS literal there would not survive the source file.
      const json = `{
        "int": 1,
        "negative": -7,
        "float": 1.5,
        "zero": 0,
        "unquotedBig": 9007199254740993,
        "str": "x",
        "bool": true,
        "nil": null,
        "arr": [1, 2.5, "three", null],
        "nested": { "a": 1, "b": { "c": 2.5 } },
        "oid": { "$oid": "507f1f77bcf86cd799439011" },
        "when": { "$date": "2020-01-01T00:00:00.000Z" },
        "dec": { "$numberDecimal": "1.5" },
        "i32": { "$numberInt": "7" },
        "f64": { "$numberDouble": "1.5" }
      }`;

      expect(parseImportedEJSON(json)).toEqual(EJSON.parse(json));
    });

    it('leaves plain numbers as numbers even on the canonical path', () => {
      // Same document as above plus one marker, so the slower path runs over all of it.
      const doc = parse(
        '{"int": 1, "float": 1.5, "i32": {"$numberInt": "7"}, "f64": {"$numberDouble": "1.5"}, "marker": {"$numberLong": "1"}}'
      );

      for (const key of ['int', 'float', 'i32', 'f64']) expect(typeof doc[key]).toBe('number');
      expect(doc.int).toBe(1);
      expect(doc.i32).toBe(7);
      expect(doc.f64).toBe(1.5);
      expect(doc.int).not.toBeInstanceOf(Int32);
      expect(doc.float).not.toBeInstanceOf(Double);
    });

    it('passes every other BSON type through untouched on the canonical path', () => {
      const doc = parse(
        JSON.stringify({
          oid: { $oid: '507f1f77bcf86cd799439011' },
          when: { $date: '2020-01-01T00:00:00.000Z' },
          dec: { $numberDecimal: '1.5' },
          marker: { $numberLong: '1' }
        })
      );

      expect(doc.oid).toBeInstanceOf(ObjectId);
      expect(doc.when).toBeInstanceOf(Date);
      expect(doc.dec).toBeInstanceOf(Decimal128);
    });

    it('is not confused by a document carrying _bsontype as an ordinary field', () => {
      // The recursion stops on prototype, not on a duck-typed marker — a document is free to have
      // a field with that name, and stopping there would leave its nested `$numberLong` unparsed.
      const doc = parse('{"_bsontype": "Long", "n": {"$numberLong": "9007199254740993"}}');

      expect(doc['_bsontype']).toBe('Long');
      expect(doc['n'].toString()).toBe('9007199254740993');
    });
  });

  describe('shapes and failures', () => {
    it('parses an array of documents as an array', () => {
      const docs = parseImportedEJSON('[{"a": {"$numberLong": "42"}}, {"a": 1}]') as any[];

      expect(docs).toHaveLength(2);
      expect(docs[0].a).toBeInstanceOf(Long);
      expect(docs[1].a).toBe(1);
    });

    it('throws on unparseable text, on both paths', () => {
      // The callers count and skip a bad document rather than losing the file, so it has to throw.
      expect(() => parseImportedEJSON('{not json')).toThrow();
      expect(() => parseImportedEJSON('{"a": {"$numberLong": }')).toThrow();
    });
  });
});
