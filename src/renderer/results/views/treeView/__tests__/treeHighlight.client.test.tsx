import { formatDisplayValue } from '@renderer/results/values/extendedJSONDisplay';
import {
  getValueColor,
  HighlightText,
  HighlightValue
} from '@renderer/results/views/treeView/treeHighlight';
import { getMongoTypeColorCSS } from '@renderer/theme';
import { render, screen } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it } from 'vitest';

describe('getValueColor', () => {
  it('colors primitives by mongo type', () => {
    expect(getValueColor('hi')).toBe(getMongoTypeColorCSS('string'));
    expect(getValueColor(42)).toBe(getMongoTypeColorCSS('number'));
    expect(getValueColor(true)).toBe(getMongoTypeColorCSS('boolean'));
  });

  it('uses fallback vars for null and undefined', () => {
    expect(getValueColor(null)).toContain('--color-mongo-type-null');
    expect(getValueColor(undefined)).toContain('--color-mongo-type-undefined');
  });

  it('maps EJSON wrappers to their type color', () => {
    expect(getValueColor({ $oid: 'abc' })).toBe(getMongoTypeColorCSS('objectId'));
    expect(getValueColor({ $date: '2020-01-01' })).toBe(getMongoTypeColorCSS('date'));
    expect(getValueColor({ $numberLong: '1' })).toBe(getMongoTypeColorCSS('number'));
  });

  it('falls back to foreground-secondary for plain objects', () => {
    expect(getValueColor({ a: 1 })).toBe('var(--color-foreground-secondary)');
  });
});

describe('HighlightText', () => {
  it('renders plain text when there is no search term', () => {
    render(<HighlightText text="hello" search="" />);
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('wraps the matching substring in a mark', () => {
    const { container } = render(<HighlightText text="hello world" search="lo" />);
    const mark = container.querySelector('.tree-match-mark');
    expect(mark).toBeInTheDocument();
    expect(mark).toHaveTextContent('lo');
  });

  it('marks every occurrence', () => {
    const { container } = render(<HighlightText text="a-a-a" search="a" />);
    expect(container.querySelectorAll('.tree-match-mark')).toHaveLength(3);
  });
});

/**
 * `HighlightValue` renders `formatDisplayValue`, the SAME thing an unsearched row renders, and
 * only adds marks to it.
 *
 * Rendering `getRawValue(value)` in a flat colour instead (the string the SEARCH matches against,
 * which is not the string the row draws) would silently redraw every matched leaf: a string loses
 * its quotes, `null` its italics, an object its inline preview. Each case below therefore
 * compares against `formatDisplayValue` rather than a literal, so it cannot drift away from what a
 * row actually shows.
 */
describe('HighlightValue', () => {
  // Cast rather than wrapped in a fragment: every `formatDisplayValue` branch returns one `<span>`.
  const unsearched = (value: unknown): string =>
    render(formatDisplayValue(value) as React.JSX.Element).container.textContent ?? '';

  const searched = (value: unknown, search: string) => {
    const { container } = render(<HighlightValue value={value} search={search} />);
    return {
      text: container.textContent ?? '',
      marks: [...container.querySelectorAll('.tree-match-mark')].map((m) => m.textContent)
    };
  };

  it('renders the value text', () => {
    const { container } = render(<HighlightValue value={42} search="" />);
    expect(container.textContent).toContain('42');
  });

  it('keeps a string’s quotes — the raw text dropped them', () => {
    const plain = unsearched('hello');
    expect(plain).toBe('"hello"');
    expect(searched('hello', 'ell')).toEqual({ text: '"hello"', marks: ['ell'] });
  });

  it('keeps an object’s inline preview instead of flattening it', () => {
    const value = { region: 'eu-west-1' };

    const hit = searched(value, 'eu-west');

    expect(hit.text).toBe(unsearched(value));
    expect(hit.marks).toEqual(['eu-west']);
  });

  it('keeps a date’s display format and relative suffix', () => {
    const value = { $date: '2026-08-01T10:20:30.000Z' };

    const hit = searched(value, '2026');

    expect(hit.text).toBe(unsearched(value));
    expect(hit.marks).toEqual(['2026']);
  });

  it('is identical to the unsearched rendering when nothing matches', () => {
    for (const value of ['a string', 42, true, null, { a: 1 }, ['x'], { $oid: 'abc' }]) {
      expect(searched(value, 'zzzz').text).toBe(unsearched(value));
      expect(searched(value, 'zzzz').marks).toEqual([]);
    }
  });
});
