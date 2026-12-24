import {
  calculateSnippetRange,
  collectEnumValues,
  detectCollectionName,
  detectLookupFromCollection,
  detectPropertyKey,
  isInCollectionCall,
  matchOperatorAtCursor,
  stringContextAt
} from '@renderer/editor/mongodb/completion/completionHelpers';
import type { SchemaField } from '@shared/types';
import { describe, expect, test } from 'vitest';

/**
 * `stringContextAt` reads the whole document before the cursor, because it has to tell a template
 * literal CLOSING on this line from one opening. So the position is expressed by slicing rather
 * than by an argument.
 */
const stringAt = (text: string, position: number) => stringContextAt(text.slice(0, position));

describe('stringContextAt', () => {
  test('not inside string', () => {
    const r = stringAt('{ status: ', 10);
    expect(r.inString).toBe(false);
    expect(r.content).toBe('');
    expect(r.stringStart).toBe(-1);
    expect(r.quoteChar).toBe('');
  });

  test('inside double-quoted string', () => {
    const r = stringAt('{ status: "pen', 14);
    expect(r.inString).toBe(true);
    expect(r.quoteChar).toBe('"');
    expect(r.stringStart).toBe(10);
    expect(r.content).toBe('pen');
  });

  test('inside single-quoted string', () => {
    const r = stringAt("{ name: 'Al", 11);
    expect(r.inString).toBe(true);
    expect(r.quoteChar).toBe("'");
    expect(r.content).toBe('Al');
  });

  test('inside backtick template literal', () => {
    const r = stringAt('`hello wo', 9);
    expect(r.inString).toBe(true);
    expect(r.quoteChar).toBe('`');
    expect(r.content).toBe('hello wo');
  });

  test('after closed double-quoted string', () => {
    const r = stringAt('{ status: "done", ', 18);
    expect(r.inString).toBe(false);
    expect(r.stringStart).toBe(-1);
  });

  test('after closed single-quoted string', () => {
    const r = stringAt("'done' ", 7);
    expect(r.inString).toBe(false);
  });

  test('handles escaped quote — stays inside', () => {
    const r = stringAt('"hello \\"world', 14);
    expect(r.inString).toBe(true);
    expect(r.content).toBe('hello \\"world');
  });

  test('handles double-escape (\\\\) — closes string', () => {
    const r = stringAt('"hello \\\\" after', 15);
    expect(r.inString).toBe(false);
  });

  test('empty text', () => {
    const r = stringAt('', 0);
    expect(r.inString).toBe(false);
    expect(r.stringStart).toBe(-1);
  });

  test('cursor immediately after opening quote', () => {
    const r = stringAt('"', 1);
    expect(r.inString).toBe(true);
    expect(r.content).toBe('');
    expect(r.stringStart).toBe(0);
  });

  test('multiple strings — cursor in second', () => {
    const r = stringAt('"first" "sec', 12);
    expect(r.inString).toBe(true);
    expect(r.stringStart).toBe(8);
    expect(r.content).toBe('sec');
  });

  test('multiple strings — cursor between them', () => {
    const r = stringAt('"first" ', 8);
    expect(r.inString).toBe(false);
  });

  test('position at 0 is never inside string', () => {
    const r = stringAt('"hello"', 0);
    expect(r.inString).toBe(false);
  });

  test('mixed quote types — double inside single is ignored', () => {
    const r = stringAt('\'he said "hi"', 14);
    expect(r.inString).toBe(true);
    expect(r.quoteChar).toBe("'");
  });

  test('escaped backslash followed by quote closes string', () => {
    // "ab\\" — escaped backslash, then real close quote
    const r = stringAt('"ab\\\\"x', 6);
    expect(r.inString).toBe(false);
  });
});

describe('matchOperatorAtCursor', () => {
  test('matches $ after {', () => {
    const r = matchOperatorAtCursor('{ $');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('');
  });

  test('matches partial operator $mat', () => {
    const r = matchOperatorAtCursor('{ $mat');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('mat');
  });

  test('matches full operator $match', () => {
    const r = matchOperatorAtCursor('{ $match');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('match');
    expect(r.operatorStart).toBe(2);
  });

  test('matches after comma', () => {
    const r = matchOperatorAtCursor('foo, $match');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('match');
  });

  test('matches after colon', () => {
    const r = matchOperatorAtCursor('key: $sum');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('sum');
  });

  test('matches after [', () => {
    const r = matchOperatorAtCursor('[$gro');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('gro');
  });

  test('matches after (', () => {
    const r = matchOperatorAtCursor('($');
    expect(r.hasOperator).toBe(true);
  });

  test('matches after whitespace', () => {
    const r = matchOperatorAtCursor('  $set');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('set');
  });

  test('matches at start of text', () => {
    const r = matchOperatorAtCursor('$ma');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('ma');
  });

  test('bare $ at start', () => {
    const r = matchOperatorAtCursor('$');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('');
  });

  test('does not match $ mid-word', () => {
    expect(matchOperatorAtCursor('hello$world').hasOperator).toBe(false);
  });

  test('does not match without $', () => {
    expect(matchOperatorAtCursor('{ status: ').hasOperator).toBe(false);
  });

  test('does not match $ after letter', () => {
    expect(matchOperatorAtCursor('a$b').hasOperator).toBe(false);
  });

  test('operatorStart is correct 0-based index', () => {
    const r = matchOperatorAtCursor('{ $match');
    expect(r.operatorStart).toBe(2); // "{ " = 2 chars, $ is at index 2
  });

  test('operatorStart is -1 when no match', () => {
    expect(matchOperatorAtCursor('no op').operatorStart).toBe(-1);
  });
});

describe('isInCollectionCall', () => {
  test('db.collection("', () => {
    expect(isInCollectionCall('db.collection("')).toBe(true);
  });

  test("db.collection('", () => {
    expect(isInCollectionCall("db.collection('")).toBe(true);
  });

  test('db.getCollection("', () => {
    expect(isInCollectionCall('db.getCollection("')).toBe(true);
  });

  test('without db prefix', () => {
    expect(isInCollectionCall('collection("')).toBe(true);
  });

  test('with whitespace before quote', () => {
    expect(isInCollectionCall('db.collection( "')).toBe(true);
  });

  test('with multiple spaces', () => {
    expect(isInCollectionCall('db.collection(   "')).toBe(true);
  });

  test('not in collection call — different method', () => {
    expect(isInCollectionCall('db.find("')).toBe(false);
  });

  test('after completed collection call', () => {
    expect(isInCollectionCall('db.collection("users")')).toBe(false);
  });

  /**
   * The collection list must survive a typed prefix and filter by it. It appears at
   * `collection('|')` and must not vanish on the first character, which reads to a user as "there
   * is no such collection" while they are narrowing it down.
   */
  test('mid-typing a collection name — still in the call, so still completing', () => {
    expect(isInCollectionCall('db.collection("user')).toBe(true);
    expect(isInCollectionCall("db.getCollection('us")).toBe(true);
  });

  test('a closed quote ends it — the argument is complete', () => {
    expect(isInCollectionCall('db.collection("users"')).toBe(false);
  });

  test('empty string', () => {
    expect(isInCollectionCall('')).toBe(false);
  });
});

describe('stringContextAt — edge cases', () => {
  test('unclosed string at end of input', () => {
    const r = stringAt('{ key: "value', 13);
    expect(r.inString).toBe(true);
    expect(r.content).toBe('value');
  });

  test('triple escape: \\\\\\" keeps string open', () => {
    // "test\\\" — escaped backslash + escaped quote → still inside
    const r = stringAt('"test\\\\\\"more', 12);
    expect(r.inString).toBe(true);
  });

  test('single quote inside double-quoted string is literal', () => {
    const r = stringAt('"it\'s fine', 10);
    expect(r.inString).toBe(true);
    expect(r.quoteChar).toBe('"');
  });

  test('backslash at very end of input', () => {
    const r = stringAt('"test\\', 6);
    expect(r.inString).toBe(true);
  });

  test('empty string literal ""', () => {
    const r = stringAt('""', 2);
    expect(r.inString).toBe(false);
  });

  test('cursor inside second of two adjacent strings', () => {
    // "a""b" → positions: 0=" 1=a 2=" 3=" 4=b 5="
    // At position 5, cursor is inside second string at 'b'
    const r = stringAt('"a""b', 5);
    expect(r.inString).toBe(true);
    expect(r.content).toBe('b');
    expect(r.stringStart).toBe(3);
  });
});

describe('matchOperatorAtCursor — edge cases', () => {
  test('$$ double dollar does not match', () => {
    expect(matchOperatorAtCursor('$$ROOT').hasOperator).toBe(false);
  });

  test('$ after tab character', () => {
    const r = matchOperatorAtCursor('{\t$match');
    expect(r.hasOperator).toBe(true);
    expect(r.partialOperator).toBe('match');
  });

  test('$ after newline', () => {
    const r = matchOperatorAtCursor('{\n$match');
    expect(r.hasOperator).toBe(true);
  });

  test('just whitespace and $', () => {
    const r = matchOperatorAtCursor('   $');
    expect(r.hasOperator).toBe(true);
  });
});

describe('calculateSnippetRange — edge cases', () => {
  test('operator at very start of line (no { before)', () => {
    const r = calculateSnippetRange('$match', 7, 0);
    expect(r.includesBraces).toBe(false);
    expect(r.startColumn).toBe(1);
    expect(r.endColumn).toBe(7);
  });

  test('multiple } after cursor — only first matched', () => {
    const r = calculateSnippetRange('{ $m}}', 5, 2);
    expect(r.includesBraces).toBe(true);
    expect(r.endColumn).toBe(6); // covers first }
  });
});

describe('detectPropertyKey — edge cases', () => {
  test('numeric-looking key: field2', () => {
    expect(detectPropertyKey('field2: "', 8)).toBe('field2');
  });

  test('key with $ and number: $gt2', () => {
    expect(detectPropertyKey('$gt2: "', 6)).toBe('$gt2');
  });

  test('no colon before string → null', () => {
    expect(detectPropertyKey('"value"', 0)).toBeNull();
  });
});

describe('detectLookupFromCollection — edge cases', () => {
  test('$graphLookup takes priority over earlier $match from', () => {
    // $graphLookup appears after $match, so it should be picked
    const text = '{ $match: { from: "ignore" } }, { $graphLookup: { from: "employees" } }';
    expect(detectLookupFromCollection(text)).toBe('employees');
  });

  test('$lookup with single-quoted from value', () => {
    expect(detectLookupFromCollection("{ $lookup: { from: 'items' }")).toBe('items');
  });
});

describe('detectCollectionName', () => {
  test('double-quoted name', () => {
    expect(detectCollectionName('db.collection("users")')).toBe('users');
  });

  test('single-quoted name', () => {
    expect(detectCollectionName("db.collection('orders')")).toBe('orders');
  });

  test('getCollection', () => {
    expect(detectCollectionName('db.getCollection("logs")')).toBe('logs');
  });

  test('without db prefix', () => {
    expect(detectCollectionName('collection("items")')).toBe('items');
  });

  test('returns last match when multiple', () => {
    expect(detectCollectionName('db.collection("first"); db.collection("second").find({')).toBe(
      'second'
    );
  });

  test('returns null when no match', () => {
    expect(detectCollectionName('db.find({})')).toBeNull();
  });

  test('returns null for empty string', () => {
    expect(detectCollectionName('')).toBeNull();
  });

  test('whitespace around name', () => {
    expect(detectCollectionName('db.collection( "users" )')).toBe('users');
  });

  test('collection name with underscores and numbers', () => {
    expect(detectCollectionName('db.collection("user_logs_v2")')).toBe('user_logs_v2');
  });
});

describe('calculateSnippetRange', () => {
  test('operator alone — no braces', () => {
    const r = calculateSnippetRange('  $match', 9, 2);
    expect(r.startColumn).toBe(3);
    expect(r.endColumn).toBe(9);
    expect(r.includesBraces).toBe(false);
  });

  test('operator with { before and } after', () => {
    const r = calculateSnippetRange('  { $mat}', 9, 4);
    expect(r.includesBraces).toBe(true);
    expect(r.startColumn).toBe(3); // includes {
    expect(r.endColumn).toBe(10); // includes }
  });

  test('operator with { and whitespace before', () => {
    const r = calculateSnippetRange('{  $m}', 5, 3);
    expect(r.includesBraces).toBe(true);
    expect(r.startColumn).toBe(1);
  });

  test('operator with { but no } after', () => {
    const r = calculateSnippetRange('{ $match', 9, 2);
    expect(r.includesBraces).toBe(true);
    expect(r.endColumn).toBe(9);
  });

  test('operator with { and } with whitespace after cursor', () => {
    const r = calculateSnippetRange('{ $m  }', 5, 2);
    expect(r.includesBraces).toBe(true);
    expect(r.endColumn).toBe(8); // includes "  }"
  });

  test('no { before operator', () => {
    const r = calculateSnippetRange('key: $match', 12, 5);
    expect(r.includesBraces).toBe(false);
    expect(r.startColumn).toBe(6);
    expect(r.endColumn).toBe(12);
  });
});

describe('detectPropertyKey', () => {
  test('unquoted key: from', () => {
    expect(detectPropertyKey('from: "', 6)).toBe('from');
  });

  test('double-quoted key: "from"', () => {
    expect(detectPropertyKey('"from": "', 8)).toBe('from');
  });

  test("single-quoted key: 'from'", () => {
    expect(detectPropertyKey("'from': '", 8)).toBe('from');
  });

  test('dotted key: address.city', () => {
    expect(detectPropertyKey('address.city: "', 14)).toBe('address.city');
  });

  test('key with $ prefix: $type', () => {
    expect(detectPropertyKey('$type: "', 7)).toBe('$type');
  });

  test('key with underscore: _id', () => {
    expect(detectPropertyKey('_id: "', 5)).toBe('_id');
  });

  test('spaces around colon', () => {
    expect(detectPropertyKey('from : "', 7)).toBe('from');
  });

  test('multiple spaces', () => {
    expect(detectPropertyKey('from  :  "', 9)).toBe('from');
  });

  test('no key (bracket before string)', () => {
    expect(detectPropertyKey('["', 1)).toBeNull();
  });

  test('empty text before stringStart', () => {
    expect(detectPropertyKey('"', 0)).toBeNull();
  });

  test('key after comma in object', () => {
    expect(detectPropertyKey('{ a: 1, b: "', 11)).toBe('b');
  });

  test('nested key', () => {
    expect(detectPropertyKey('{ outer: { inner: "', 18)).toBe('inner');
  });
});

describe('detectLookupFromCollection', () => {
  test('$lookup with double-quoted from', () => {
    expect(detectLookupFromCollection('{ $lookup: { from: "orders", ')).toBe('orders');
  });

  test('$lookup with single-quoted from', () => {
    expect(detectLookupFromCollection("{ $lookup: { from: 'items', ")).toBe('items');
  });

  test('$graphLookup', () => {
    expect(detectLookupFromCollection('{ $graphLookup: { from: "categories", ')).toBe('categories');
  });

  test('from with whitespace', () => {
    expect(detectLookupFromCollection('{ $lookup: { from :  "orders" , ')).toBe('orders');
  });

  test('returns null when no $lookup/$graphLookup', () => {
    expect(detectLookupFromCollection('{ $match: { from: "x" }')).toBeNull();
  });

  test('returns null when no from field', () => {
    expect(detectLookupFromCollection('{ $lookup: { localField: "')).toBeNull();
  });

  test('picks last $lookup when multiple', () => {
    expect(
      detectLookupFromCollection('{ $lookup: { from: "first" } }, { $lookup: { from: "second", ')
    ).toBe('second');
  });

  test('empty string', () => {
    expect(detectLookupFromCollection('')).toBeNull();
  });

  test('$lookup at very start', () => {
    expect(detectLookupFromCollection('$lookup: { from: "test" }')).toBe('test');
  });
});

describe('collectEnumValues', () => {
  test('empty fields → empty map', () => {
    expect(collectEnumValues([]).size).toBe(0);
  });

  test('field with enum values', () => {
    const fields: SchemaField[] = [
      { name: 'status', types: ['string'], count: 100, enumValues: ['active', 'inactive'] }
    ];
    const r = collectEnumValues(fields);
    expect(r.size).toBe(1);
    expect(r.get('status')).toEqual(['active', 'inactive']);
  });

  test('field without enumValues → skipped', () => {
    const fields: SchemaField[] = [{ name: 'name', types: ['string'], count: 100 }];
    expect(collectEnumValues(fields).size).toBe(0);
  });

  test('field with empty enumValues array → skipped', () => {
    const fields: SchemaField[] = [{ name: 'name', types: ['string'], count: 100, enumValues: [] }];
    expect(collectEnumValues(fields).size).toBe(0);
  });

  test('nested field produces dotted path', () => {
    const fields: SchemaField[] = [
      {
        name: 'address',
        types: ['object'],
        count: 100,
        nested: [{ name: 'state', types: ['string'], count: 100, enumValues: ['CA', 'NY', 'TX'] }]
      }
    ];
    const r = collectEnumValues(fields);
    expect(r.get('address.state')).toEqual(['CA', 'NY', 'TX']);
    expect(r.has('address')).toBe(false);
  });

  test('deeply nested (3 levels)', () => {
    const fields: SchemaField[] = [
      {
        name: 'a',
        types: ['object'],
        count: 10,
        nested: [
          {
            name: 'b',
            types: ['object'],
            count: 10,
            nested: [{ name: 'c', types: ['string'], count: 10, enumValues: ['x', 'y'] }]
          }
        ]
      }
    ];
    expect(collectEnumValues(fields).get('a.b.c')).toEqual(['x', 'y']);
  });

  test('multiple top-level fields', () => {
    const fields: SchemaField[] = [
      { name: 'status', types: ['string'], count: 100, enumValues: ['active', 'inactive'] },
      { name: 'role', types: ['string'], count: 100, enumValues: ['admin', 'user'] },
      { name: 'name', types: ['string'], count: 100 }
    ];
    const r = collectEnumValues(fields);
    expect(r.size).toBe(2);
    expect(r.get('status')).toEqual(['active', 'inactive']);
    expect(r.get('role')).toEqual(['admin', 'user']);
  });

  test('explicit prefix parameter', () => {
    const fields: SchemaField[] = [
      { name: 'type', types: ['string'], count: 10, enumValues: ['A', 'B'] }
    ];
    expect(collectEnumValues(fields, 'item').get('item.type')).toEqual(['A', 'B']);
  });

  test('mixed: top-level enum + nested enum + non-enum', () => {
    const fields: SchemaField[] = [
      { name: 'status', types: ['string'], count: 100, enumValues: ['on', 'off'] },
      { name: 'count', types: ['number'], count: 100 },
      {
        name: 'meta',
        types: ['object'],
        count: 50,
        nested: [
          { name: 'source', types: ['string'], count: 50, enumValues: ['web', 'api'] },
          { name: 'timestamp', types: ['date'], count: 50 }
        ]
      }
    ];
    const r = collectEnumValues(fields);
    expect(r.size).toBe(2);
    expect(r.get('status')).toEqual(['on', 'off']);
    expect(r.get('meta.source')).toEqual(['web', 'api']);
  });

  test('parent with enum + nested with enum', () => {
    const fields: SchemaField[] = [
      {
        name: 'address',
        types: ['object'],
        count: 100,
        enumValues: ['home', 'work'],
        nested: [
          { name: 'type', types: ['string'], count: 100, enumValues: ['residential', 'commercial'] }
        ]
      }
    ];
    const r = collectEnumValues(fields);
    expect(r.get('address')).toEqual(['home', 'work']);
    expect(r.get('address.type')).toEqual(['residential', 'commercial']);
  });
});
