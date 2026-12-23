import {
  extractExtendedJSONValue,
  isExtendedJSONType
} from '@renderer/results/values/extendedJSON';
import {
  expandPathSegments,
  extractDocumentId,
  extractFieldPath
} from '@renderer/results/values/pathUtils';
import { describe, expect, it } from 'vitest';

describe('extractFieldPath', () => {
  it('strips doc[N] prefix and returns simple field', () => {
    expect(extractFieldPath('doc[0].name')).toBe('name');
  });

  it('handles nested dot path', () => {
    expect(extractFieldPath('doc[0].address.city')).toBe('address.city');
  });

  it('converts bracket notation to dot notation', () => {
    expect(extractFieldPath('doc[0].tags[0]')).toBe('tags.0');
  });

  it('handles deeply nested path with multiple arrays', () => {
    expect(extractFieldPath('doc[0].prop1.prop2[0].prop3.prop4[1].prop5')).toBe(
      'prop1.prop2.0.prop3.prop4.1.prop5'
    );
  });

  it('handles path without doc prefix', () => {
    expect(extractFieldPath('items[2].name')).toBe('items.2.name');
  });

  it('handles consecutive array indices', () => {
    expect(extractFieldPath('doc[0].matrix[0][1]')).toBe('matrix.0.1');
  });

  it('handles high doc index', () => {
    expect(extractFieldPath('doc[999].field')).toBe('field');
  });

  it('handles TableView-style dot-bracket paths (.[0])', () => {
    expect(extractFieldPath('doc[0].nested1.a.[0].b.[0].c')).toBe('nested1.a.0.b.0.c');
  });

  it('handles mixed bracket styles', () => {
    expect(extractFieldPath('doc[0].arr[0].sub.[1].val')).toBe('arr.0.sub.1.val');
  });
});

describe('extractDocumentId', () => {
  it('extracts ObjectId from extended JSON', () => {
    const data = [{ _id: { $oid: 'abc123def456abc123def456' } }];
    const id = extractDocumentId(
      'doc[0].field',
      data,
      isExtendedJSONType,
      extractExtendedJSONValue
    );
    expect(id).toBe('abc123def456abc123def456');
  });

  it('extracts plain string _id', () => {
    const data = [{ _id: 'my-id' }];
    const id = extractDocumentId(
      'doc[0].field',
      data,
      isExtendedJSONType,
      extractExtendedJSONValue
    );
    expect(id).toBe('my-id');
  });

  it('returns null for missing _id', () => {
    const data = [{ name: 'test' }];
    const id = extractDocumentId(
      'doc[0].field',
      data,
      isExtendedJSONType,
      extractExtendedJSONValue
    );
    expect(id).toBeNull();
  });

  it('returns null for non-array data', () => {
    const id = extractDocumentId(
      'doc[0].field',
      'not-array',
      isExtendedJSONType,
      extractExtendedJSONValue
    );
    expect(id).toBeNull();
  });

  it('returns null for invalid path', () => {
    const data = [{ _id: 'test' }];
    const id = extractDocumentId('invalid', data, isExtendedJSONType, extractExtendedJSONValue);
    expect(id).toBeNull();
  });
});

describe('expandPathSegments', () => {
  it('splits simple dot path', () => {
    expect(expandPathSegments('address.city')).toEqual(['address', 'city']);
  });

  it('expands bracket notation into separate segments', () => {
    expect(expandPathSegments('tags[0]')).toEqual(['tags', '0']);
  });

  it('handles mixed dots and brackets', () => {
    expect(expandPathSegments('prop1.prop2[0].prop3')).toEqual(['prop1', 'prop2', '0', 'prop3']);
  });

  it('handles deeply nested array path', () => {
    expect(expandPathSegments('a.b[0].c.d[1].e')).toEqual(['a', 'b', '0', 'c', 'd', '1', 'e']);
  });

  it('handles doc prefix when handleDocPrefix is true', () => {
    expect(expandPathSegments('doc[0].name', true)).toEqual(['0', 'name']);
  });

  it('treats doc[N] as regular bracket when handleDocPrefix is false', () => {
    expect(expandPathSegments('doc[0].name', false)).toEqual(['doc', '0', 'name']);
  });

  it('handles single segment', () => {
    expect(expandPathSegments('name')).toEqual(['name']);
  });

  it('handles TableView-style dot-bracket (.[0])', () => {
    expect(expandPathSegments('a.[0].b.[1].c')).toEqual(['a', '0', 'b', '1', 'c']);
  });

  it('handles pure bracket segment [0]', () => {
    expect(expandPathSegments('[0].name')).toEqual(['0', 'name']);
  });

  // The TreeView appends `[key]` per array level, so an element of an array of arrays arrives
  // as `matrix[0][1]`. Matching only the last group would leave `matrix[0]` as a key name: the
  // optimistic result patch and its rollback would both walk into nothing, and an edit that did
  // reach Mongo would leave the old value on screen. `extractFieldPath` handles it, and the two
  // halves of one save must agree.

  it('expands every index of a nested array element', () => {
    expect(expandPathSegments('matrix[0][1]')).toEqual(['matrix', '0', '1']);
  });

  it('expands three levels of nesting', () => {
    expect(expandPathSegments('cube[2][0][1]')).toEqual(['cube', '2', '0', '1']);
  });

  it('expands a nested array reached through a sub-document', () => {
    expect(expandPathSegments('a.b[0][1].c')).toEqual(['a', 'b', '0', '1', 'c']);
  });

  it('agrees with the dot path extractFieldPath builds for the same input', () => {
    // The two must describe the same location: one addresses the cached document, the other
    // becomes the `$set` key.
    expect(expandPathSegments('matrix[0][1]')).toEqual(
      extractFieldPath('doc[3].matrix[0][1]').split('.')
    );
  });

  it('still leaves a bracket it cannot read as part of the key', () => {
    expect(expandPathSegments('weird[abc]')).toEqual(['weird[abc]']);
    expect(expandPathSegments('a[0]b')).toEqual(['a[0]b']);
  });

  it('drops the doc prefix even when the part carries two indices', () => {
    expect(expandPathSegments('doc[0][1]', true)).toEqual(['0', '1']);
  });
});
