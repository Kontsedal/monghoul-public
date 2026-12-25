import { describe, expect, it } from 'bun:test';
import { fixFor } from '../heroFilmOneBug';

const numbers = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `SH-${index + 1}`);

describe('fixFor', () => {
  it.each([1, 5, 6, 38])('names each of %i orders once, five in a line', (count) => {
    const code = fixFor(numbers(count));
    const list = code.slice(0, code.indexOf('];'));
    expect([...(list.match(/SH-\d+/g) ?? [])]).toEqual(numbers(count));
    expect(list.trim().split('\n')).toHaveLength(1 + Math.ceil(count / 5));
  });

  it('changes an order only while it is still pending', () => {
    expect(fixFor(numbers(2))).toContain("{ orderNumber: { $in: paid }, status: 'pending' }");
  });
});
