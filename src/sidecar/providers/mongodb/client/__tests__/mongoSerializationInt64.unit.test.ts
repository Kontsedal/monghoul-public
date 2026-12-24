import { describe, expect, it } from 'bun:test';
import { mongoUtils } from '@sidecar/providers/mongodb/client/mongoSerialization';
import { Binary, Decimal128, Double, Int32, Long, ObjectId, Timestamp } from 'bson';

/**
 * Relaxed Extended JSON renders an int64 as a plain JSON number, which silently rounds anything
 * past 2^53. The renderer's Edit and Delete build their filters out of what they were given, so a
 * Long `_id` would produce a filter that matches no document, and a Long FIELD would be written
 * back as the rounded double whenever a document was saved.
 *
 * The serializer restores int64 after serializing. Everything else keeps the relaxed shape, which
 * the whole result viewer is written against: canonical mode would tag every ordinary number too.
 */
describe('serializeResult — int64 survives', () => {
  const serialize = (value: unknown) => mongoUtils.serializeResult(value) as any;

  it('keeps a Long _id exact rather than rounding it to a double', () => {
    const out = serialize([{ _id: Long.fromString('9223372036854775807'), n: 1 }]);

    expect(out[0]._id).toEqual({ $numberLong: '9223372036854775807' });
  });

  it('keeps a Long FIELD exact, not only an _id', () => {
    const out = serialize([{ _id: 'a', big: Long.fromString('9007199254740993') }]);

    expect(out[0].big).toEqual({ $numberLong: '9007199254740993' });
  });

  it('keeps a Long nested in an object and in an array', () => {
    const out = serialize([
      {
        _id: 'a',
        nested: { deep: { value: Long.fromString('9007199254740993') } },
        list: [Long.fromString('1'), Long.fromString('9007199254740993')]
      }
    ]);

    expect(out[0].nested.deep.value).toEqual({ $numberLong: '9007199254740993' });
    expect(out[0].list).toEqual([{ $numberLong: '1' }, { $numberLong: '9007199254740993' }]);
  });

  it('keeps a single Long returned as the whole result', () => {
    expect(serialize(Long.fromString('9007199254740993'))).toEqual({
      $numberLong: '9007199254740993'
    });
  });

  it('leaves every other type in its relaxed shape', () => {
    const oid = new ObjectId();
    const when = new Date('2026-01-02T03:04:05.000Z');
    const out = serialize([
      {
        _id: oid,
        int: new Int32(7),
        dbl: new Double(1.5),
        plain: 42,
        dec: Decimal128.fromString('1.10'),
        when,
        bin: new Binary(Buffer.from('abc'), 4),
        ts: new Timestamp({ t: 1, i: 2 }),
        text: 'hello',
        flag: true,
        nothing: null
      }
    ]);

    expect(out[0]._id).toEqual({ $oid: oid.toHexString() });
    // Relaxed: an int32 and a double are plain numbers, and neither can lose anything.
    expect(out[0].int).toBe(7);
    expect(out[0].dbl).toBe(1.5);
    expect(out[0].plain).toBe(42);
    expect(out[0].dec).toEqual({ $numberDecimal: '1.10' });
    expect(out[0].when).toEqual({ $date: '2026-01-02T03:04:05Z' });
    expect(out[0].bin.$binary.subType).toBe('04');
    // A Timestamp EXTENDS Long in bson, so an `instanceof` check here would rewrite it as a
    // meaningless integer. It has to keep its own shape.
    expect(out[0].ts).toEqual({ $timestamp: { t: 1, i: 2 } });
    expect(out[0].text).toBe('hello');
    expect(out[0].flag).toBe(true);
    expect(out[0].nothing).toBeNull();
  });

  it('leaves a result that holds no Long untouched', () => {
    const docs = [{ _id: 'a', n: 1 }, { _id: 'b' }];

    expect(serialize(docs)).toEqual(docs);
  });

  it('still answers for a write result and for an empty list', () => {
    expect(serialize({ acknowledged: true, insertedCount: 2 })).toEqual({
      acknowledged: true,
      insertedCount: 2
    });
    expect(serialize([])).toEqual([]);
  });
});
