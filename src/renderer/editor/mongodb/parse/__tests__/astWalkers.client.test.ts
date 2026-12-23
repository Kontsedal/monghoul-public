import {
  buildParentMap,
  classifyMethod,
  extractCollectionFromChain,
  findNodeAtOffset,
  findProperty,
  getArgumentIndex,
  getArrayStringValues,
  getMethodName,
  getObjectKeys,
  getObjectKeyValues,
  getStringPropertyValue,
  isInLibraryCallChain,
  resolveCalleeRoot
} from '@renderer/editor/mongodb/parse/astWalkers';
import { parseExpression, parseFullText } from '@renderer/editor/mongodb/parse/parseToAst';
import type { ArrayExpression, CallExpression, ObjectExpression } from 'estree';
import { describe, expect, it } from 'vitest';

describe('resolveCalleeRoot', () => {
  it('resolves simple identifier', () => {
    const ast = parseFullText('dayjs()');
    const call = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(call.callee)).toBe('dayjs');
  });

  it('resolves member expression chain', () => {
    const ast = parseFullText('luxon.DateTime.now()');
    const call = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(call.callee)).toBe('luxon');
  });

  it('resolves chained call', () => {
    const ast = parseFullText('dayjs().add(1, "day")');
    const call = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(call.callee)).toBe('dayjs');
  });

  it('resolves lodash', () => {
    const ast = parseFullText('_.groupBy(arr, fn)');
    const call = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(call.callee)).toBe('_');
  });

  it('resolves db.collection chain', () => {
    const ast = parseFullText('db.collection("users").find({})');
    const call = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(call.callee)).toBe('db');
  });

  it('returns null for non-identifier node', () => {
    const ast = parseFullText('42');
    const expr = (ast.body[0] as any).expression;
    expect(resolveCalleeRoot(expr)).toBeNull();
  });
});

describe('isInLibraryCallChain', () => {
  it('detects lodash call', () => {
    const text = '_.groupBy(arr, ';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(node).not.toBeNull();
    expect(isInLibraryCallChain(node!, parentMap)).toBe(true);
  });

  it('detects dayjs call chain', () => {
    const text = 'dayjs().add(1, ';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(node).not.toBeNull();
    expect(isInLibraryCallChain(node!, parentMap)).toBe(true);
  });

  it('detects faker call', () => {
    const text = 'faker.person.firstName(';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(node).not.toBeNull();
    expect(isInLibraryCallChain(node!, parentMap)).toBe(true);
  });

  it('returns false for MongoDB calls', () => {
    const text = 'db.collection("users").find({ ';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(node).not.toBeNull();
    expect(isInLibraryCallChain(node!, parentMap)).toBe(false);
  });

  it('detects luxon chain', () => {
    const text = 'luxon.DateTime.fromISO(';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(node).not.toBeNull();
    expect(isInLibraryCallChain(node!, parentMap)).toBe(true);
  });

  it('returns false for unknown identifier', () => {
    const text = 'myLib.doStuff(';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(isInLibraryCallChain(node!, parentMap)).toBe(false);
  });

  it('detects library in nested MongoDB context', () => {
    const text = 'db.collection("x").find({ date: dayjs().subtract(';
    const ast = parseFullText(text);
    const parentMap = buildParentMap(ast);
    const node = findNodeAtOffset(ast, text.length - 1);
    expect(isInLibraryCallChain(node!, parentMap)).toBe(true);
  });
});

describe('findNodeAtOffset', () => {
  it('finds node in object expression', () => {
    const text = '({ status: "active" })';
    const ast = parseFullText(text);
    const node = findNodeAtOffset(ast, 12);
    expect(node).not.toBeNull();
    expect(node!.type).toBe('Literal');
  });

  it('returns null for offset past end', () => {
    const ast = parseFullText('x');
    expect(findNodeAtOffset(ast, 100)).toBeNull();
  });

  it('finds deepest node when multiple overlap', () => {
    const ast = parseFullText('({ a: { b: 1 } })');
    const node = findNodeAtOffset(ast, 11); // at "1"
    expect(node).not.toBeNull();
    expect(node!.type).toBe('Literal');
  });

  it('finds identifier at start of text', () => {
    const ast = parseFullText('db.collection("x")');
    const node = findNodeAtOffset(ast, 0);
    expect(node).not.toBeNull();
  });
});

describe('getMethodName', () => {
  it('extracts method name from member expression', () => {
    const ast = parseFullText('db.collection("x").find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(getMethodName(call)).toBe('find');
  });

  it('returns null for non-member callee', () => {
    const ast = parseFullText('find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(getMethodName(call)).toBeNull();
  });
});

describe('classifyMethod', () => {
  it('classifies all query methods', () => {
    for (const m of [
      'find',
      'findOne',
      'countDocuments',
      'deleteOne',
      'deleteMany',
      'findOneAndDelete'
    ]) {
      expect(classifyMethod(m)).toBe('query');
    }
  });

  it('classifies distinct as fieldName', () => {
    expect(classifyMethod('distinct')).toBe('fieldName');
  });

  it('classifies all update methods', () => {
    for (const m of [
      'updateOne',
      'updateMany',
      'findOneAndUpdate',
      'findOneAndReplace',
      'replaceOne'
    ]) {
      expect(classifyMethod(m)).toBe('update');
    }
  });

  it('classifies insert methods', () => {
    expect(classifyMethod('insertOne')).toBe('insert');
    expect(classifyMethod('insertMany')).toBe('insert');
  });

  it('classifies aggregate', () => {
    expect(classifyMethod('aggregate')).toBe('aggregation');
  });

  it('returns null for unknown', () => {
    expect(classifyMethod('customMethod')).toBeNull();
    expect(classifyMethod('sort')).toBeNull();
    expect(classifyMethod('limit')).toBeNull();
  });
});

describe('extractCollectionFromChain', () => {
  it('extracts from db.collection("name")', () => {
    const ast = parseFullText('db.collection("users").find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(extractCollectionFromChain(call.callee)).toBe('users');
  });

  it('extracts from db.getCollection("name")', () => {
    const ast = parseFullText('db.getCollection("orders").find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(extractCollectionFromChain(call.callee)).toBe('orders');
  });

  it('returns null when no collection call', () => {
    const ast = parseFullText('someObj.find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(extractCollectionFromChain(call.callee)).toBeNull();
  });

  it('extracts from deeply chained call', () => {
    const ast = parseFullText('db.collection("logs").find({}).sort({}).limit(10)');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(extractCollectionFromChain(call.callee)).toBe('logs');
  });

  it('returns null when collection arg is not a string literal', () => {
    const ast = parseFullText('db.collection(varName).find({})');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(extractCollectionFromChain(call.callee)).toBeNull();
  });
});

describe('getObjectKeys', () => {
  it('extracts unquoted keys', () => {
    const node = parseExpression('{ total: 1, count: 2 }') as ObjectExpression;
    expect(getObjectKeys(node)).toEqual(['total', 'count']);
  });

  it('extracts quoted keys', () => {
    const node = parseExpression('{ "first name": 1, \'age\': 2 }') as ObjectExpression;
    expect(getObjectKeys(node)).toEqual(['first name', 'age']);
  });

  it('handles empty object', () => {
    const node = parseExpression('{}') as ObjectExpression;
    expect(getObjectKeys(node)).toEqual([]);
  });

  it('skips nested keys', () => {
    const node = parseExpression('{ outer: { inner: 1 }, other: 2 }') as ObjectExpression;
    expect(getObjectKeys(node)).toEqual(['outer', 'other']);
  });

  it('handles $-prefixed keys', () => {
    const node = parseExpression('{ $match: {}, $sort: {} }') as ObjectExpression;
    expect(getObjectKeys(node)).toEqual(['$match', '$sort']);
  });
});

describe('getObjectKeyValues', () => {
  it('extracts key-value pairs with literal values', () => {
    const text = '{ total: 1, name: "test" }';
    const node = parseExpression(text) as ObjectExpression;
    const result = getObjectKeyValues(node, `(\n${text}\n)`);
    expect(result.length).toBe(2);
    expect(result[0]!.key).toBe('total');
    expect(result[0]!.valueLiteral).toBe('1');
  });

  it('detects exclusion mode values', () => {
    const text = '{ password: 0, secret: 0 }';
    const node = parseExpression(text) as ObjectExpression;
    const result = getObjectKeyValues(node, `(\n${text}\n)`);
    expect(result.every((kv) => kv.valueLiteral === '0')).toBe(true);
  });
});

describe('findProperty', () => {
  it('finds a property by key name', () => {
    const node = parseExpression('{ from: "orders", as: "result" }') as ObjectExpression;
    const prop = findProperty(node, 'from');
    expect(prop).toBeDefined();
    expect(prop!.type).toBe('Property');
  });

  it('returns undefined for missing key', () => {
    const node = parseExpression('{ from: "orders" }') as ObjectExpression;
    expect(findProperty(node, 'missing')).toBeUndefined();
  });

  it('finds quoted keys', () => {
    const node = parseExpression('{ "from": "orders" }') as ObjectExpression;
    expect(findProperty(node, 'from')).toBeDefined();
  });

  it('returns undefined for empty object', () => {
    const node = parseExpression('{}') as ObjectExpression;
    expect(findProperty(node, 'any')).toBeUndefined();
  });
});

describe('getStringPropertyValue', () => {
  it('extracts string value', () => {
    const node = parseExpression('{ from: "orders", as: "result" }') as ObjectExpression;
    expect(getStringPropertyValue(node, 'from')).toBe('orders');
    expect(getStringPropertyValue(node, 'as')).toBe('result');
  });

  it('returns undefined for missing key', () => {
    const node = parseExpression('{ from: "orders" }') as ObjectExpression;
    expect(getStringPropertyValue(node, 'as')).toBeUndefined();
  });

  it('returns undefined for non-string value', () => {
    const node = parseExpression('{ from: 42 }') as ObjectExpression;
    expect(getStringPropertyValue(node, 'from')).toBeUndefined();
  });

  it('returns undefined for object value', () => {
    const node = parseExpression('{ from: { x: 1 } }') as ObjectExpression;
    expect(getStringPropertyValue(node, 'from')).toBeUndefined();
  });

  it('returns undefined for array value', () => {
    const node = parseExpression('{ from: [1, 2] }') as ObjectExpression;
    expect(getStringPropertyValue(node, 'from')).toBeUndefined();
  });
});

describe('getArrayStringValues', () => {
  it('extracts string values from array', () => {
    const node = parseExpression('["a", "b", "c"]') as ArrayExpression;
    expect(getArrayStringValues(node)).toEqual(['a', 'b', 'c']);
  });

  it('skips non-string elements', () => {
    const node = parseExpression('["a", 42, true, "b", null]') as ArrayExpression;
    expect(getArrayStringValues(node)).toEqual(['a', 'b']);
  });

  it('returns empty for empty array', () => {
    const node = parseExpression('[]') as ArrayExpression;
    expect(getArrayStringValues(node)).toEqual([]);
  });

  it('returns empty for array with no strings', () => {
    const node = parseExpression('[1, 2, 3]') as ArrayExpression;
    expect(getArrayStringValues(node)).toEqual([]);
  });
});

describe('getArgumentIndex', () => {
  it('returns 0 for first argument', () => {
    const ast = parseFullText('foo(a, b, c)');
    const call = (ast.body[0] as any).expression as CallExpression;
    const firstArgStart = (call.arguments[0] as any).start;
    expect(getArgumentIndex(call, firstArgStart)).toBe(0);
  });

  it('returns 1 for second argument', () => {
    const ast = parseFullText('foo(a, b, c)');
    const call = (ast.body[0] as any).expression as CallExpression;
    const secondArgStart = (call.arguments[1] as any).start;
    expect(getArgumentIndex(call, secondArgStart)).toBe(1);
  });

  it('returns 2 for third argument', () => {
    const ast = parseFullText('foo(a, b, c)');
    const call = (ast.body[0] as any).expression as CallExpression;
    const thirdArgStart = (call.arguments[2] as any).start;
    expect(getArgumentIndex(call, thirdArgStart)).toBe(2);
  });

  it('returns 0 for empty arguments', () => {
    const ast = parseFullText('foo()');
    const call = (ast.body[0] as any).expression as CallExpression;
    expect(getArgumentIndex(call, 4)).toBe(0);
  });

  it('returns correct index for object arguments', () => {
    const ast = parseFullText('foo({ a: 1 }, { b: 2 })');
    const call = (ast.body[0] as any).expression as CallExpression;
    const secondArgStart = (call.arguments[1] as any).start;
    expect(getArgumentIndex(call, secondArgStart)).toBe(1);
  });
});
