import { describe, expect, it } from 'bun:test';
import { jsonDepth, sameJson } from '@sidecar/platform/jsonValues';

const nest = (levels: number): unknown => {
  let value: unknown = 1;
  for (let level = 0; level < levels; level++) value = [value];
  return value;
};

describe('jsonDepth', () => {
  it('counts the nested levels, a scalar as 0', () => {
    expect(jsonDepth(1)).toBe(0);
    expect(jsonDepth(null)).toBe(0);
    expect(jsonDepth({})).toBe(1);
    expect(jsonDepth({ a: [1, { b: 2 }] })).toBe(3);
    expect(jsonDepth(nest(40))).toBe(40);
  });

  it('stops past its limit, and takes a very deep value with no stack overflow', () => {
    expect(jsonDepth(nest(40), 10)).toBe(11);
    expect(jsonDepth(nest(200_000), 64)).toBe(65);
  });
});

describe('sameJson', () => {
  it('ignores key order and an undefined key, and sees a changed value', () => {
    expect(sameJson({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameJson({ a: 1 }, { a: '1' })).toBe(false);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
  });
});
