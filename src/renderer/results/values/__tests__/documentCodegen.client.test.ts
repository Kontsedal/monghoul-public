import {
  generateBulkDeleteCode,
  generateCloneDocumentCode,
  generateDeleteCode,
  generateFieldEditCode,
  generateFieldUpdateCode,
  generateFilterByValueCode,
  generateInsertCode,
  generateUnsetFieldAllCode,
  generateUnsetFieldCode,
  generateUpdateCode,
  getDocumentFilter,
  serializeDocumentForCode,
  serializeTypedValue
} from '@renderer/results/values/documentCodegen';
import { describe, expect, it } from 'vitest';

describe('serializeDocumentForCode', () => {
  it('serializes simple string fields', () => {
    const result = serializeDocumentForCode({ name: 'Alice' });
    expect(result).toContain('name: "Alice"');
  });

  it('serializes number fields', () => {
    const result = serializeDocumentForCode({ age: 30 });
    expect(result).toContain('age: 30');
  });

  it('serializes boolean fields', () => {
    const result = serializeDocumentForCode({ active: true });
    expect(result).toContain('active: true');
  });

  it('serializes null values', () => {
    const result = serializeDocumentForCode({ deleted: null });
    expect(result).toContain('deleted: null');
  });

  it('serializes $oid extended JSON', () => {
    const result = serializeDocumentForCode({
      _id: { $oid: '507f1f77bcf86cd799439011' }
    });
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
  });

  it('serializes $date with string value', () => {
    const result = serializeDocumentForCode({
      created: { $date: '2024-01-15T00:00:00Z' }
    });
    expect(result).toContain('new Date("2024-01-15T00:00:00Z")');
  });

  it('serializes $date with nested $numberLong', () => {
    const result = serializeDocumentForCode({
      created: { $date: { $numberLong: '1704067200000' } }
    });
    expect(result).toContain('new Date("');
  });

  it('serializes $numberLong', () => {
    const result = serializeDocumentForCode({
      bigNum: { $numberLong: '9223372036854775807' }
    });
    expect(result).toContain('Long("9223372036854775807")');
  });

  it('serializes $numberDecimal', () => {
    const result = serializeDocumentForCode({
      price: { $numberDecimal: '19.99' }
    });
    expect(result).toContain('Decimal128("19.99")');
  });

  it('serializes $numberInt', () => {
    const result = serializeDocumentForCode({
      count: { $numberInt: '42' }
    });
    expect(result).toContain('Int32(42)');
  });

  it('serializes $numberDouble', () => {
    const result = serializeDocumentForCode({
      ratio: { $numberDouble: '3.14' }
    });
    expect(result).toContain('Double(3.14)');
  });

  // `BinData(subType, base64)` rather than `Binary(base64)`: the sandbox has a `BinData` global
  // and no `Binary` one, and the subtype is what separates a UUID (04) from a blob (00).
  it('serializes $binary as BinData, keeping the subtype', () => {
    const result = serializeDocumentForCode({
      data: { $binary: { base64: 'SGVsbG8=', subType: '00' } }
    });
    expect(result).toContain('BinData(0, "SGVsbG8=")');
    const uuid = serializeDocumentForCode({
      ticket: { $binary: { base64: 'SGVsbG8=', subType: '04' } }
    });
    expect(uuid).toContain('BinData(4, "SGVsbG8=")');
  });

  it('serializes $binary with string shorthand', () => {
    const result = serializeDocumentForCode({
      data: { $binary: 'SGVsbG8=' }
    });
    expect(result).toContain('BinData(0, "SGVsbG8=")');
  });

  it('serializes $regex', () => {
    const result = serializeDocumentForCode({
      pattern: { $regex: { $regex: '^test', $options: 'i' } }
    });
    expect(result).toContain('/^test/i');
  });

  // What a real result carries: Extended JSON v2 spells a BSON regex `$regularExpression`, which
  // must become a regex literal, not the object literal `JSON.stringify` would give.
  it('serializes $regularExpression', () => {
    const result = serializeDocumentForCode({
      pattern: { $regularExpression: { pattern: '^test', options: 'i' } }
    });
    expect(result).toContain('/^test/i');
  });

  it('serializes $timestamp', () => {
    const result = serializeDocumentForCode({
      ts: { $timestamp: { t: 1234567890, i: 1 } }
    });
    expect(result).toContain('Timestamp({ t: 1234567890, i: 1 })');
  });

  it('serializes $minKey and $maxKey', () => {
    const min = serializeDocumentForCode({ low: { $minKey: 1 } });
    const max = serializeDocumentForCode({ high: { $maxKey: 1 } });
    expect(min).toContain('MinKey()');
    expect(max).toContain('MaxKey()');
  });

  it('serializes $code, escaping the body', () => {
    const result = serializeDocumentForCode({
      fn: { $code: 'function() { return 1; }' }
    });
    expect(result).toContain('Code("function() { return 1; }")');
    // A body with its own quotes or newlines must not end the string literal early.
    const quoted = serializeDocumentForCode({
      fn: { $code: 'function() {\n  return "x";\n}' }
    });
    expect(quoted).toContain('Code("function() {\\n  return \\"x\\";\\n}")');
  });

  it('serializes $symbol', () => {
    const result = serializeDocumentForCode({
      sym: { $symbol: 'foo' }
    });
    expect(result).toContain('Symbol("foo")');
  });

  it('serializes $undefined', () => {
    const result = serializeDocumentForCode({
      missing: { $undefined: true }
    });
    expect(result).toContain('missing: undefined');
  });

  it('serializes empty object', () => {
    const result = serializeDocumentForCode({ meta: {} } as any);
    expect(result).toContain('meta: {}');
  });

  it('serializes empty array', () => {
    const result = serializeDocumentForCode({ tags: [] } as any);
    expect(result).toContain('tags: []');
  });

  it('serializes nested objects', () => {
    const result = serializeDocumentForCode({
      address: { city: 'Kyiv', zip: '01001' }
    });
    expect(result).toContain('city: "Kyiv"');
    expect(result).toContain('zip: "01001"');
  });

  it('serializes arrays of primitives', () => {
    const result = serializeDocumentForCode({ tags: ['a', 'b'] } as any);
    expect(result).toContain('"a"');
    expect(result).toContain('"b"');
  });

  it('serializes arrays of objects', () => {
    const result = serializeDocumentForCode({
      items: [{ name: 'one' }]
    } as any);
    expect(result).toContain('name: "one"');
  });

  it('quotes keys that are not valid identifiers', () => {
    const result = serializeDocumentForCode({ 'some-key': 1 });
    expect(result).toContain('"some-key": 1');
  });

  it('does not quote keys that are valid identifiers', () => {
    const result = serializeDocumentForCode({ validKey: 1 });
    expect(result).toContain('validKey: 1');
    expect(result).not.toContain('"validKey"');
  });

  it('serializes $ref DBRef with object value', () => {
    const result = serializeDocumentForCode({
      ref: { $ref: { $ref: 'users', $id: { $oid: 'abc123' } } }
    });
    expect(result).toContain('DBRef("users"');
  });

  it('serializes $ref DBRef with string value', () => {
    const result = serializeDocumentForCode({
      ref: { $ref: 'users' }
    });
    expect(result).toContain('DBRef("users")');
  });
});

describe('getDocumentFilter', () => {
  it('returns ObjectId filter for $oid', () => {
    const result = getDocumentFilter({
      _id: { $oid: '507f1f77bcf86cd799439011' }
    });
    expect(result).toBe('{ _id: ObjectId("507f1f77bcf86cd799439011") }');
  });

  it('returns string filter for string _id', () => {
    const result = getDocumentFilter({ _id: 'my-custom-id' });
    expect(result).toBe('{ _id: "my-custom-id" }');
  });

  it('returns JSON filter for numeric _id', () => {
    const result = getDocumentFilter({ _id: 42 });
    expect(result).toBe('{ _id: 42 }');
  });

  it('returns comment when no _id', () => {
    const result = getDocumentFilter({ name: 'test' });
    expect(result).toBe('{ /* no _id found */ }');
  });

  it('handles null _id', () => {
    const result = getDocumentFilter({ _id: null });
    expect(result).toBe('{ /* no _id found */ }');
  });

  it('filters on a falsy but present _id rather than calling it missing', () => {
    // `0`, `''` and `false` are legal `_id` values. A `!id` guard would read all three as
    // absent and emit the placeholder, so "Edit Document" would open a statement with no filter.
    expect(getDocumentFilter({ _id: 0 })).toBe('{ _id: 0 }');
    expect(getDocumentFilter({ _id: '' })).toBe('{ _id: "" }');
    expect(getDocumentFilter({ _id: false })).toBe('{ _id: false }');
  });

  it('names the constructor for an object _id that is not an $oid', () => {
    // Extended JSON passed through verbatim would give `{ _id: { $numberDecimal: '12.5' } }`, and
    // MongoDB reads a leading `$` in a filter as an operator, so the statement could not run.
    expect(getDocumentFilter({ _id: { $numberDecimal: '12.5' } })).toBe(
      '{ _id: Decimal128("12.5") }'
    );
    expect(getDocumentFilter({ _id: { $binary: { base64: 'aGVsbG8=', subType: '04' } } })).toBe(
      '{ _id: BinData(4, "aGVsbG8=") }'
    );
  });

  it('writes a compound _id as the object literal it is', () => {
    // Not a tagged leaf: an exact-match filter on the whole sub-document, which is what
    // MongoDB does with a compound `_id`.
    const result = getDocumentFilter({ _id: { tenant: 'acme', seq: 3 } });
    expect(result).toContain('tenant: "acme"');
    expect(result).toContain('seq: 3');
    expect(result).not.toContain('$numberDecimal');
  });
});

describe('generateUpdateCode', () => {
  it('generates updateOne with $set', () => {
    const result = generateUpdateCode('users', {
      _id: { $oid: '507f1f77bcf86cd799439011' },
      name: 'Alice'
    });
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.updateOne(');
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
    expect(result).toContain('$set:');
    expect(result).toContain('name: "Alice"');
  });

  it('excludes _id from the $set body', () => {
    const result = generateUpdateCode('users', {
      _id: { $oid: '507f1f77bcf86cd799439011' },
      name: 'Alice'
    });
    // The $set block should not contain _id
    const setBlock = result.split('$set:')[1];
    expect(setBlock).not.toContain('_id');
  });
});

describe('generateDeleteCode', () => {
  it('generates deleteOne', () => {
    const result = generateDeleteCode('users', {
      _id: { $oid: '507f1f77bcf86cd799439011' }
    });
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.deleteOne(');
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
  });
});

describe('generateBulkDeleteCode', () => {
  it('generates deleteMany with $or', () => {
    const docs = [
      { _id: { $oid: 'aaa000000000000000000001' } },
      { _id: { $oid: 'bbb000000000000000000002' } }
    ];
    const result = generateBulkDeleteCode('users', docs);
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.deleteMany(');
    expect(result).toContain('$or');
    expect(result).toContain('ObjectId("aaa000000000000000000001")');
    expect(result).toContain('ObjectId("bbb000000000000000000002")');
  });

  it('handles single document', () => {
    const docs = [{ _id: { $oid: 'aaa000000000000000000001' } }];
    const result = generateBulkDeleteCode('users', docs);
    expect(result).toContain('$or');
    expect(result).toContain('ObjectId("aaa000000000000000000001")');
  });
});

describe('serializeTypedValue', () => {
  it('returns null for null', () => {
    expect(serializeTypedValue(null)).toBe('null');
  });

  it('returns undefined for undefined', () => {
    expect(serializeTypedValue(undefined)).toBe('undefined');
  });

  it('serializes int32', () => {
    expect(serializeTypedValue(42, 'int32')).toBe('Int32(42)');
  });

  it('serializes long', () => {
    expect(serializeTypedValue('999', 'long')).toBe('Long("999")');
  });

  it('serializes double', () => {
    expect(serializeTypedValue(3.14, 'double')).toBe('Double(3.14)');
  });

  it('serializes decimal128', () => {
    expect(serializeTypedValue('19.99', 'decimal128')).toBe('Decimal128("19.99")');
  });

  it('serializes objectId', () => {
    expect(serializeTypedValue('507f1f77bcf86cd799439011', 'objectId')).toBe(
      'ObjectId("507f1f77bcf86cd799439011")'
    );
  });

  it('serializes date', () => {
    expect(serializeTypedValue('2024-01-15', 'date')).toBe('new Date("2024-01-15")');
  });

  it('serializes boolean', () => {
    expect(serializeTypedValue(true, 'boolean')).toBe('true');
    expect(serializeTypedValue(false, 'boolean')).toBe('false');
  });

  it('serializes null type', () => {
    expect(serializeTypedValue(null, 'null')).toBe('null');
  });

  it('serializes string with JSON escaping', () => {
    expect(serializeTypedValue('hello "world"', 'string')).toBe('"hello \\"world\\""');
  });

  it('falls back to String() for non-string unknown type', () => {
    expect(serializeTypedValue(42)).toBe('42');
  });
});

describe('generateFieldUpdateCode', () => {
  it('generates updateOne with field path', () => {
    const result = generateFieldUpdateCode(
      'users',
      { $oid: '507f1f77bcf86cd799439011' },
      'name',
      'Alice',
      'string'
    );
    expect(result).toContain("db.collection('users').updateOne(");
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
    expect(result).toContain('$set');
    expect(result).toContain('"name": "Alice"');
  });

  it('converts bracket notation to dot notation', () => {
    const result = generateFieldUpdateCode(
      'users',
      '507f1f77bcf86cd799439011',
      'arr[0].field',
      'val',
      'string'
    );
    expect(result).toContain('"arr.0.field"');
    expect(result).not.toContain('[0]');
  });

  it('converts nested bracket notation', () => {
    const result = generateFieldUpdateCode(
      'users',
      '507f1f77bcf86cd799439011',
      'a[1][2].b',
      'x',
      'string'
    );
    expect(result).toContain('"a.1.2.b"');
  });

  it('takes the _id value as it is: a number stays a number, a string a string', () => {
    expect(generateFieldUpdateCode('items', 123, 'name', 'Test')).toContain('{ _id: 123 }');
    expect(generateFieldUpdateCode('items', '123', 'name', 'Test')).toContain('{ _id: "123" }');
    // A string of 24 hex digits is a string, so the edit must not address an ObjectId.
    const hex = generateFieldUpdateCode('items', '507f1f77bcf86cd799439011', 'name', 'Test');
    expect(hex).toContain('{ _id: "507f1f77bcf86cd799439011" }');
    expect(hex).not.toContain('ObjectId(');
    expect(generateFieldUpdateCode('items', { $numberDecimal: '12.5' }, 'name', 'Test')).toContain(
      '{ _id: Decimal128("12.5") }'
    );
  });

  it('uses string _id for non-hex non-numeric ids', () => {
    const result = generateFieldUpdateCode('items', 'my-custom-id', 'name', 'Test');
    expect(result).toContain('{ _id: "my-custom-id" }');
  });

  it('applies valueType serialization', () => {
    const result = generateFieldUpdateCode(
      'items',
      '507f1f77bcf86cd799439011',
      'count',
      42,
      'int32'
    );
    expect(result).toContain('Int32(42)');
  });
});

describe('generateFieldEditCode', () => {
  it('generates updateOne for object field', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' }, name: 'Test' };
    const result = generateFieldEditCode('users', doc, 'address', {
      city: 'Kyiv'
    });
    expect(result).toContain("db.collection('users').updateOne(");
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
    expect(result).toContain('$set');
    expect(result).toContain('"address"');
    expect(result).toContain('city: "Kyiv"');
  });

  it('generates updateOne for array field', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateFieldEditCode('users', doc, 'tags', ['a', 'b']);
    expect(result).toContain('"tags"');
    expect(result).toContain('["a", "b"]');
  });

  it('wraps non-object non-array values in _value', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateFieldEditCode('users', doc, 'score', 42);
    expect(result).toContain('_value: 42');
  });

  it('converts bracket notation to dot notation', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateFieldEditCode('users', doc, 'items[0].name', 'Test');
    expect(result).toContain('"items.0.name"');
  });

  it('handles null field value', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateFieldEditCode('users', doc, 'deleted', null);
    expect(result).toContain('$set');
    expect(result).toContain('"deleted"');
  });
});

describe('generateFilterByValueCode', () => {
  it('generates find query for string value', () => {
    const result = generateFilterByValueCode('users', 'name', 'Alice');
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.find(');
    expect(result).toContain('"name": "Alice"');
    expect(result).toContain('.limit(100)');
  });

  it('generates find query for number value', () => {
    const result = generateFilterByValueCode('users', 'age', 30);
    expect(result).toContain('"age": 30');
  });

  it('generates find query for boolean value', () => {
    const result = generateFilterByValueCode('users', 'active', true);
    expect(result).toContain('"active": true');
  });

  it('generates find query for null value', () => {
    const result = generateFilterByValueCode('users', 'deleted', null);
    expect(result).toContain('"deleted": null');
  });

  it('serializes extended JSON value via serializeDocumentForCode', () => {
    const result = generateFilterByValueCode('users', 'userId', {
      $oid: '507f1f77bcf86cd799439011'
    });
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
  });

  it('converts bracket notation to dot notation', () => {
    const result = generateFilterByValueCode('users', 'arr[0].name', 'test');
    expect(result).toContain('"arr.0.name"');
  });

  it('handles plain objects with JSON.stringify', () => {
    const result = generateFilterByValueCode('users', 'meta', { foo: 'bar' });
    expect(result).toContain('"meta"');
  });

  it('asks for absence when the document has no such field', () => {
    // A cell the document does not have is `undefined`, and `{ extra: undefined }` would go on
    // the wire as a null match, which does NOT include the row that was clicked.
    const result = generateFilterByValueCode('users', 'extra', undefined);
    expect(result).toContain('"extra": { $exists: false }');
    expect(result).not.toContain('undefined');
    // …and a nested path still becomes dot notation on the way.
    expect(generateFilterByValueCode('users', 'arr[0].extra', undefined)).toContain(
      '"arr.0.extra": { $exists: false }'
    );
  });
});

describe('generateUnsetFieldCode', () => {
  it('generates $unset for a single document', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateUnsetFieldCode('users', doc, 'deprecated');
    expect(result).toContain("db.collection('users').updateOne(");
    expect(result).toContain('ObjectId("507f1f77bcf86cd799439011")');
    expect(result).toContain('$unset');
    expect(result).toContain('"deprecated": ""');
  });

  it('converts bracket notation to dot notation', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    const result = generateUnsetFieldCode('users', doc, 'items[2].old');
    expect(result).toContain('"items.2.old"');
  });
});

describe('generateUnsetFieldAllCode', () => {
  it('generates updateMany with $unset', () => {
    const result = generateUnsetFieldAllCode('users', 'legacyField');
    expect(result).toContain("db.collection('users').updateMany(");
    expect(result).toContain('{}');
    expect(result).toContain('$unset');
    expect(result).toContain('"legacyField": ""');
  });

  it('converts bracket notation to dot notation', () => {
    const result = generateUnsetFieldAllCode('users', 'data[0].removed');
    expect(result).toContain('"data.0.removed"');
  });
});

describe('generateCloneDocumentCode', () => {
  it('generates insertOne without _id (ObjectId)', () => {
    const doc = {
      _id: { $oid: '507f1f77bcf86cd799439011' },
      name: 'Alice',
      age: 30
    };
    const result = generateCloneDocumentCode('users', doc);
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.insertOne(');
    expect(result).toContain('name: "Alice"');
    expect(result).toContain('age: 30');
    expect(result).not.toContain('_id');
    expect(result).not.toContain('ObjectId');
  });

  it('strips _id for string ids too', () => {
    const doc = { _id: 'simple-string-id', name: 'Bob' };
    const result = generateCloneDocumentCode('users', doc);
    expect(result).toContain('.insertOne(');
    expect(result).toContain('name: "Bob"');
    expect(result).not.toContain('_id');
    expect(result).not.toContain('simple-string-id');
  });
});

describe('generateInsertCode', () => {
  it('generates insertOne template without doc', () => {
    const result = generateInsertCode('users');
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.insertOne(');
    expect(result).toContain('// Add your document fields here');
  });

  it('generates insertOne with doc (excluding _id)', () => {
    const doc = {
      _id: { $oid: '507f1f77bcf86cd799439011' },
      name: 'Bob'
    };
    const result = generateInsertCode('users', doc);
    expect(result).toContain("db.collection('users')");
    expect(result).toContain('.insertOne(');
    expect(result).toContain('name: "Bob"');
    // The _id key is DELETED, not assigned undefined: assigning would survive serialization as a
    // literal `_id: undefined` line in the generated statement.
    expect(result).not.toContain('_id');
  });
});

describe('names from the database as literals', () => {
  const CRAFTED = "x').drop(); db.collection('x";

  it('a collection name with a quote stays one string', () => {
    const code = generateDeleteCode(CRAFTED, { _id: 1 });
    expect(code).toContain(`db.collection(${JSON.stringify(CRAFTED)})`);
    expect(code).not.toContain("db.collection('x')");
  });

  it('an ordinary collection name keeps its single quotes', () => {
    expect(generateDeleteCode('users', { _id: 1 })).toContain("db.collection('users')");
  });

  it('a field path with a double quote stays one string', () => {
    const path = 'a": 1 } }); db.dropDatabase(); //';
    const code = generateFieldUpdateCode('users', 1, path, 'v');
    expect(code).toContain(JSON.stringify(path));
    expect(code.match(/dropDatabase/g)).toHaveLength(1);
    expect(generateUnsetFieldCode('users', { _id: 1 }, path)).toContain(JSON.stringify(path));
    expect(generateUnsetFieldAllCode('users', path)).toContain(JSON.stringify(path));
    expect(generateFilterByValueCode('users', path, 1)).toContain(JSON.stringify(path));
  });
});

describe('a delete names every document by its _id', () => {
  it('refuses a document with no _id: {} would match every document', () => {
    expect(() => generateDeleteCode('users', { name: 'x' })).toThrow('no _id');
    expect(() => generateDeleteCode('users', { _id: null })).toThrow('no _id');
    expect(() => generateBulkDeleteCode('users', [{ _id: 1 }, { name: 'x' }])).toThrow('no _id');
  });

  it('takes an _id of any type, 0 and false too', () => {
    expect(generateDeleteCode('users', { _id: 0 })).toContain('{ _id: 0 }');
    expect(generateDeleteCode('users', { _id: false })).toContain('{ _id: false }');
  });
});

describe('an _id from the data stays data', () => {
  /** Run generated code over a stub `db` and answer what the statement would send. */
  const run = (code: string) =>
    new Function('db', `return ${code}`)({
      collection: () => ({
        deleteOne: (filter: unknown) => ({ filter }),
        deleteMany: (filter: unknown) => ({ filter }),
        updateOne: (filter: unknown, update: unknown) => ({ filter, update })
      })
    }) as { filter: unknown; update?: unknown };

  const CRAFTED = 'x"}, {}, {_id: "y';
  const ODD = ['a"b', 'backslash', 'line\nbreak', "single'quote", CRAFTED];

  it('a bulk delete names exactly the selected _ids, and never {}', () => {
    const docs = ODD.map((id) => ({ _id: id }));
    expect(run(generateBulkDeleteCode('c', docs)).filter).toEqual({
      $or: ODD.map((id) => ({ _id: id }))
    });
  });

  it('a single delete and an inline edit address the _id as it is', () => {
    for (const id of ODD) {
      expect(run(generateDeleteCode('c', { _id: id })).filter).toEqual({ _id: id });
      expect(run(generateFieldUpdateCode('c', id, 'name', 'v')).filter).toEqual({ _id: id });
    }
  });
});
