import { formatCellValue } from '@renderer/results/values/extendedJSONDisplay';
import {
  HighlightCellValue,
  HighlightText
} from '@renderer/results/views/tableView/tableHighlight';
import { render } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it } from 'vitest';

describe('HighlightText', () => {
  it('renders plain text when there is no search', () => {
    const { container } = render(<HighlightText text="hello world" search="" />);
    expect(container.textContent).toBe('hello world');
    expect(container.querySelectorAll('.tv-match-mark')).toHaveLength(0);
  });

  it('wraps every case-insensitive match in a highlight mark', () => {
    const { container } = render(<HighlightText text="Foo foo FOO" search="foo" />);
    const marks = container.querySelectorAll('.tv-match-mark');
    expect(marks).toHaveLength(3);
    expect(container.textContent).toBe('Foo foo FOO');
  });
});

describe('HighlightCellValue', () => {
  it('highlights a matching substring of a string cell', () => {
    const { container } = render(<HighlightCellValue value="hello world" search="world" />);
    const marks = container.querySelectorAll('.tv-match-mark');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.textContent).toBe('world');
  });

  it('renders the value without marks when the search does not match', () => {
    const { container } = render(<HighlightCellValue value="hello world" search="zzz" />);
    expect(container.querySelectorAll('.tv-match-mark')).toHaveLength(0);
  });
});

/**
 * A searched cell must draw the same thing an unsearched cell draws, with marks added.
 * Highlighting over `getCellDisplayText` (the value's plain text) would show `Object{3}` where a
 * cell otherwise shows a 120-character inline preview, and a matched date would drop the user's
 * format and its relative suffix for a raw ISO string. Searching would change the width and the
 * look of the very rows it draws attention to, and the column auto-fit (which measures the normal
 * rendering) would be fitted to text nobody can see.
 *
 * Every case compares against `formatCellValue` directly rather than against a literal, so the
 * assertions cannot drift away from what the cells render.
 */
describe('HighlightCellValue — a searched cell draws what an unsearched cell draws', () => {
  /**
   * The text a cell renders with no search active. Cast rather than wrapped in a fragment: every
   * `formatCellValue` branch returns a single `<span>`, and a wrapper would change what
   * `firstElementChild` means for the wrapper case below.
   */
  const renderPlain = (value: unknown) => render(formatCellValue(value) as React.JSX.Element);
  const unsearched = (value: unknown): string => renderPlain(value).container.textContent ?? '';

  /** The text a cell renders WITH a search active. */
  const searched = (value: unknown, search: string) => {
    const { container } = render(<HighlightCellValue value={value} search={search} />);
    return {
      text: container.textContent ?? '',
      marks: [...container.querySelectorAll('.tv-match-mark')].map((m) => m.textContent),
      html: container.innerHTML
    };
  };

  it('keeps an object cell’s inline preview instead of collapsing it to Object{n}', () => {
    const value = { status: 'active', region: 'eu-west-1', retries: 3 };

    const plain = unsearched(value);
    const hit = searched(value, 'region');

    // Not `Object{3}`: the field name searched for must be present.
    expect(plain).not.toMatch(/^Object\{/);
    expect(hit.text).toBe(plain);
    expect(hit.marks).toEqual(['region']);
  });

  it('marks a match INSIDE the preview — impossible before, since the preview was not drawn', () => {
    const value = { status: 'active', region: 'eu-west-1' };

    const hit = searched(value, 'eu-west');

    expect(hit.marks).toEqual(['eu-west']);
    expect(hit.text).toBe(unsearched(value));
  });

  it('keeps an array cell’s preview rather than collapsing it to Array[n]', () => {
    const value = ['alpha', 'beta', 'gamma'];

    const plain = unsearched(value);
    const hit = searched(value, 'beta');

    expect(plain).not.toMatch(/^Array\[/);
    expect(hit.text).toBe(plain);
    expect(hit.marks).toEqual(['beta']);
  });

  it('keeps the cell’s own wrapper element, attributes and all', () => {
    const value = 'hello world';

    // The wrapper is where a string cell's type colour and a preview's mono face live, and
    // highlighting must keep it. Compared as ATTRIBUTES rather than as a literal colour, because
    // the theme's custom properties do not resolve under happy-dom: what is pinned is that the
    // element survives, whatever it is styled with.
    const plainWrapper = renderPlain(value).container.firstElementChild;
    const { container } = render(<HighlightCellValue value={value} search="world" />);
    const hitWrapper = container.firstElementChild;

    expect(hitWrapper?.tagName).toBe(plainWrapper?.tagName);
    expect(hitWrapper?.getAttribute('style')).toBe(plainWrapper?.getAttribute('style'));
    expect(hitWrapper?.getAttribute('class')).toBe(plainWrapper?.getAttribute('class'));
    expect(container.querySelectorAll('.tv-match-mark')).toHaveLength(1);
  });

  it('keeps a date cell’s display format and its relative suffix', () => {
    const value = { $date: '2026-08-01T10:20:30.000Z' };

    const plain = unsearched(value);
    const hit = searched(value, '2026');

    expect(hit.text).toBe(plain);
    expect(hit.marks).toEqual(['2026']);
  });

  it('leaves a null cell as the italic null it always was', () => {
    const plain = unsearched(null);
    const hit = searched(null, 'null');

    expect(hit.text).toBe(plain);
    expect(hit.marks).toEqual(['null']);
  });

  it('is unchanged from the unsearched rendering when nothing matches', () => {
    for (const value of [
      'a string',
      42,
      true,
      null,
      { nested: { deep: 1 } },
      ['x', 'y'],
      { $oid: '507f1f77bcf86cd799439011' }
    ]) {
      expect(searched(value, 'zzzz-no-match').text).toBe(unsearched(value));
      expect(searched(value, 'zzzz-no-match').marks).toEqual([]);
    }
  });

  it('marks every occurrence, not just the first', () => {
    const value = { a: 'repeat', b: 'repeat' };

    expect(searched(value, 'repeat').marks).toEqual(['repeat', 'repeat']);
  });
});
