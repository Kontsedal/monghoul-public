/**
 * The plan row's custom properties hold no cycle. A row the filter keeps on a match's path and
 * that is also selected once set `--color-foreground` from `--color-foreground-secondary` and
 * `--color-foreground-secondary` from `--color-foreground` on one element: CSS makes both
 * invalid, and the row lost its text contrast and its role colours.
 */
import { rowStyleOf } from '@renderer/results/views/explainView/components/planRowStyles';
import { describe, expect, it } from 'vitest';

/** A cycle among the custom properties one style object defines, or null. */
function cycleOf(style: Record<string, unknown>): string[] | null {
  const own = new Map(
    Object.entries(style).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith('--') && typeof entry[1] === 'string'
    )
  );
  const refs = (value: string) =>
    [...value.matchAll(/var\(\s*(--[\w-]+)/g)].flatMap((match) =>
      match[1] && own.has(match[1]) ? [match[1]] : []
    );
  const walk = (name: string, path: string[]): string[] | null => {
    if (path.includes(name)) return [...path, name];
    for (const next of refs(own.get(name) ?? '')) {
      const found = walk(next, [...path, name]);
      if (found) return found;
    }
    return null;
  };
  for (const name of own.keys()) {
    const found = walk(name, []);
    if (found) return found;
  }
  return null;
}

describe('the plan row styles', () => {
  it('finds the cycle of the old path and selected rows', () => {
    expect(
      cycleOf({
        '--color-foreground': 'var(--color-foreground-secondary)',
        '--color-foreground-secondary': 'color-mix(in srgb, var(--color-foreground) 60%, red)'
      })
    ).not.toBeNull();
  });

  it('holds no cycle in any state of a row', () => {
    for (const dimmed of [false, true]) {
      for (const path of [false, true]) {
        for (const match of [false, true]) {
          for (const selected of [false, true]) {
            const style = rowStyleOf({ dimmed, path, match, selected }) as Record<string, unknown>;
            expect(cycleOf(style), JSON.stringify({ dimmed, path, match, selected })).toBeNull();
          }
        }
      }
    }
  });

  it('lets the selection replace the path, and sets the text from theme tokens only', () => {
    const style = rowStyleOf({ dimmed: false, path: true, match: false, selected: true }) as Record<
      string,
      string
    >;
    expect(style['--color-foreground']).toBeUndefined();
    for (const [name, value] of Object.entries(style)) {
      if (name === '--color-foreground' || name === '--color-foreground-secondary') {
        expect(value).not.toMatch(/var\(--color-foreground/);
      }
    }
  });
});
