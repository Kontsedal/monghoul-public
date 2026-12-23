import {
  generateCloneDocumentCode,
  generateFieldEditCode,
  generateUpdateCode,
  serializeTypedValue
} from '@renderer/results/values/documentCodegen';
import {
  documentCopyText,
  exactEditType,
  exactMarkAtPath,
  exactMarkInDocument,
  exactTypesTruncatedFor,
  indexExactTypes,
  renumberExactTypes
} from '@renderer/results/values/exactTypeIndex';
import type { ExactTypeMark } from '@shared/types';
import { describe, expect, it } from 'vitest';

/**
 * The renderer's side of the exact result types: the marks the sidecar stores beside a result,
 * found from the document they belong to, and what edit and copy write.
 */

const MARKS: ExactTypeMark[] = [
  { path: [0, 'd'], type: 'double' },
  { path: [0, 'z'], type: 'negZero' },
  { path: [0, 'l'], type: 'long', value: '5' },
  { path: [0, 'u'], type: 'undefined' },
  { path: [0, 'lit'], type: 'literalKey' },
  { path: [0, 'nested', 'x'], type: 'double' },
  { path: [0, 'nested', 'nu'], type: 'undefined' },
  { path: [0, 'list', 1], type: 'double' },
  { path: [0, 'items', 0], type: 'literalKey' }
];

function result() {
  const value = [
    {
      _id: 1,
      d: 2,
      z: 0,
      l: 5,
      u: null,
      lit: { $oid: 'abc' },
      nested: { x: 3, nu: null },
      list: [4, 5],
      items: [{ $oid: 'def' }, { $foo: 1 }],
      plain: 7
    }
  ];
  indexExactTypes(value, MARKS);
  return value;
}

describe('the index', () => {
  it("finds a mark from the document's home, in any order a view shows it", () => {
    const value = result();
    const doc = value[0]!;
    expect(exactMarkInDocument([...value].reverse()[0], ['d'])?.type).toBe('double');
    expect(exactMarkInDocument(doc, ['nested', 'x'])?.type).toBe('double');
    expect(exactMarkInDocument(doc, ['list', 1])?.type).toBe('double');
    expect(exactMarkInDocument(doc, ['list', 0])).toBeUndefined();
    expect(exactMarkInDocument(doc, ['plain'])).toBeUndefined();
    expect(exactMarkAtPath(value, ['0', 'nested', 'x'])?.type).toBe('double');
    expect(exactMarkAtPath(value, [])).toBeUndefined();
  });

  it('a document a refetch reuses at another position reads its new marks', () => {
    const a = { _id: 'a', n: 5 };
    const b = { _id: 'b', n: 7 };
    indexExactTypes([a, b], [{ path: [0, 'n'], type: 'long', value: '5' }]);
    expect(exactMarkInDocument(a, ['n'])?.type).toBe('long');
    // The next result holds the same objects in another order, with marks for its own positions:
    // b now carries a mark and a carries none.
    indexExactTypes([b, a], [{ path: [0, 'n'], type: 'long', value: '7' }]);
    expect(exactMarkInDocument(b, ['n'])).toEqual({ path: [0, 'n'], type: 'long', value: '7' });
    expect(exactMarkInDocument(a, ['n'])).toBeUndefined();
  });

  it('a value indexed again with other marks reads the new ones', () => {
    const value = [{ d: 2 }];
    indexExactTypes(value, [{ path: [0, 'd'], type: 'double' }]);
    indexExactTypes(value, []);
    expect(exactMarkInDocument(value[0], ['d'])).toBeUndefined();
  });

  it('indexes nothing for a result with no marks', () => {
    const value = [{ d: 2 }];
    indexExactTypes(value, undefined);
    expect(exactMarkInDocument(value[0], ['d'])).toBeUndefined();
  });
});

describe('renumberExactTypes', () => {
  it("moves a kept document's marks to its new position and drops a deleted one's", () => {
    const marks: ExactTypeMark[] = [
      { path: [0, 'n'], type: 'long', value: '5' },
      { path: [1, 'm', 'x'], type: 'double' },
      { path: [2, 'z'], type: 'negZero' }
    ];
    expect(renumberExactTypes(marks, [1, 2])).toEqual([
      { path: [0, 'm', 'x'], type: 'double' },
      { path: [1, 'z'], type: 'negZero' }
    ]);
    expect(renumberExactTypes(marks, [])).toBeUndefined();
    expect(renumberExactTypes(undefined, [0])).toBeUndefined();
  });

  it('after a delete, the next document keeps its own types (the review scenario)', () => {
    const a = { _id: 'a', n: 5, m: { x: 2 } };
    const b = { _id: 'b', n: 7, m: { x: 4 } };
    const marks: ExactTypeMark[] = [
      { path: [0, 'n'], type: 'long', value: '5' },
      { path: [0, 'm', 'x'], type: 'double' }
    ];
    indexExactTypes([a, b], marks);
    indexExactTypes([b], renumberExactTypes(marks, [1]));
    expect(generateUpdateCode('c', b)).toContain('n: 7');
    expect(generateUpdateCode('c', b)).toContain('x: 4');
    expect(generateUpdateCode('c', b)).not.toContain('Long(');
  });
});

describe('exactEditType', () => {
  it('starts a marked number as its exact type, and nothing else', () => {
    expect(exactEditType({ path: [], type: 'double' }, 2)).toEqual({ type: 'double', value: '2' });
    expect(exactEditType({ path: [], type: 'double' }, 2.5)).toBeUndefined();
    expect(exactEditType({ path: [], type: 'double' }, '2')).toBeUndefined();
    expect(exactEditType({ path: [], type: 'negZero' }, 0)).toEqual({
      type: 'double',
      value: '-0'
    });
    expect(exactEditType({ path: [], type: 'negZero' }, 3)).toBeUndefined();
    expect(exactEditType({ path: [], type: 'long', value: '5' }, 5)).toEqual({
      type: 'long',
      value: '5'
    });
    expect(exactEditType({ path: [], type: 'long', value: '5' }, 9)).toBeUndefined();
    expect(
      exactEditType({ path: [], type: 'long', value: '5' }, { $numberLong: '5' })
    ).toBeUndefined();
    expect(exactEditType(undefined, 2)).toBeUndefined();
  });
});

describe('documentCopyText', () => {
  it('writes the marked values as Extended JSON, the rest as before', () => {
    const doc = result()[0]!;
    expect(JSON.parse(documentCopyText(doc))).toEqual({
      _id: 1,
      d: { $numberDouble: '2.0' },
      z: { $numberDouble: '-0.0' },
      l: { $numberLong: '5' },
      u: { $undefined: true },
      lit: { $oid: 'abc' },
      nested: { x: { $numberDouble: '3.0' }, nu: { $undefined: true } },
      list: [4, { $numberDouble: '5.0' }],
      items: [{ $oid: 'def' }, { $foo: 1 }],
      plain: 7
    });
  });

  it('copies a document with no marks exactly as JSON.stringify did', () => {
    const doc = { a: 1, b: [2, { c: 3 }], __proto__x: 1 };
    expect(documentCopyText(doc)).toBe(JSON.stringify(doc, null, 2));
  });

  it('writes a value an edit changed since as it is now', () => {
    const doc = result()[0]!;
    doc.d = 2.5;
    doc.z = 4;
    doc.l = 9;
    doc.u = 'set' as never;
    expect(JSON.parse(documentCopyText(doc))).toMatchObject({ d: 2.5, z: 4, l: 9, u: 'set' });
  });

  it('writes a large whole-number double in canonical text', () => {
    const value = [{ big: 1e21 }];
    indexExactTypes(value, [{ path: [0, 'big'], type: 'double' }]);
    expect(JSON.parse(documentCopyText(value[0]))).toEqual({ big: { $numberDouble: '1e+21' } });
  });

  it('copies a selection, each document with its own marks', () => {
    const value = result();
    expect(JSON.parse(documentCopyText([value[0]]))[0].d).toEqual({ $numberDouble: '2.0' });
  });
});

describe('the code generator', () => {
  it('Edit Document writes each exact type and leaves a top-level undefined field out', () => {
    const code = generateUpdateCode('c', result()[0]!);
    expect(code).toContain('d: Double(2)');
    expect(code).toContain('z: Double(-0)');
    expect(code).toContain('l: Long("5")');
    expect(code).toContain('x: Double(3)');
    expect(code).toContain('Double(5)');
    expect(code).toContain('$oid: "abc"');
    expect(code).not.toContain('ObjectId("abc")');
    expect(code).not.toMatch(/\n\s+u: /);
    // A nested undefined writes null: the whole sub-document is replaced.
    expect(code).toContain('nu: null');
    expect(code).toContain('plain: 7');
  });

  it('writes a value an edit changed since as it is now', () => {
    const doc = result()[0]!;
    doc.d = 2.5;
    doc.z = 4;
    doc.l = 9;
    doc.u = 'set' as never;
    const code = generateUpdateCode('c', doc);
    expect(code).toContain('d: 2.5');
    expect(code).toContain('z: 4');
    expect(code).toContain('l: 9');
    expect(code).not.toContain('Long(');
    expect(code).toContain('u: "set"');
  });

  it('Clone reads the marks from the document it copies', () => {
    const code = generateCloneDocumentCode('c', result()[0]!);
    expect(code).toContain('d: Double(2)');
    expect(code).toContain('l: Long("5")');
    // An insert writes null for undefined: the driver cannot write BSON undefined.
    expect(code).toContain('u: null');
  });

  it('Clone of a document whose one other field is a $ key writes it as a field', () => {
    const value = [{ _id: 3, $tag: 'x' }];
    indexExactTypes(value, [{ path: [0], type: 'literalKey' }]);
    expect(generateCloneDocumentCode('c', value[0]!)).toContain('$tag: "x"');
  });

  it('Edit Field of an array writes its marked items, objects included', () => {
    const doc = result()[0]!;
    expect(generateFieldEditCode('c', doc, 'list', doc.list)).toContain('Double(5)');
    const items = generateFieldEditCode('c', doc, 'items', doc.items);
    expect(items).toContain('$oid: "def"');
    expect(items).not.toContain('ObjectId("def")');
  });

  it('Edit Field writes a real ObjectId as its constructor, inside an array or as the field', () => {
    const value = [
      {
        _id: 4,
        refs: [{ $oid: '64b7f0c2a1b2c3d4e5f60718' }],
        ref: { $oid: '64b7f0c2a1b2c3d4e5f60719' }
      }
    ];
    indexExactTypes(value, [{ path: [0, 'other'], type: 'double' }]);
    const doc = value[0]!;
    expect(generateFieldEditCode('c', doc, 'refs', doc.refs)).toContain(
      'ObjectId("64b7f0c2a1b2c3d4e5f60718")'
    );
    expect(generateFieldEditCode('c', doc, 'ref', doc.ref)).toContain(
      'ObjectId("64b7f0c2a1b2c3d4e5f60719")'
    );
  });

  it('Edit Field of a marked $-key field writes it as a literal', () => {
    const value = [{ _id: 5, lit: { $oid: 'abc' } }];
    indexExactTypes(value, [{ path: [0, 'lit'], type: 'literalKey' }]);
    const code = generateFieldEditCode('c', value[0]!, 'lit', value[0]!.lit);
    expect(code).toContain('$oid: "abc"');
    expect(code).not.toContain('ObjectId(');
  });

  it('an inline edit of -0 as a double keeps its sign', () => {
    expect(serializeTypedValue(-0, 'double')).toBe('Double(-0)');
    expect(serializeTypedValue('-0', 'double')).toBe('Double(-0)');
    expect(serializeTypedValue(0, 'double')).toBe('Double(0)');
  });

  it('writes a document with no marks as before', () => {
    expect(generateUpdateCode('c', { _id: 9, a: 2, b: { c: 3 } })).toContain('a: 2');
  });
});

describe('exactTypesTruncatedFor', () => {
  it('says whether the result a document is shown in dropped its marks', () => {
    const kept = [{ n: 1 }];
    const dropped = [{ n: 2 }];
    indexExactTypes(kept, undefined);
    indexExactTypes(dropped, undefined, true);
    expect(exactTypesTruncatedFor(kept[0])).toBe(false);
    expect(exactTypesTruncatedFor(dropped[0])).toBe(true);
    expect(exactTypesTruncatedFor({ n: 3 })).toBe(false);
    // The same value indexed again with the flag answers the new flag.
    indexExactTypes(kept, undefined, true);
    expect(exactTypesTruncatedFor(kept[0])).toBe(true);
  });
});
