import { cn } from '@renderer/utils/cn';
import { describe, expect, it } from 'vitest';

describe('cn', () => {
  it('joins class names', () => {
    expect(cn('a', 'b')).toBe('a b');
  });

  it('drops falsy values and supports conditionals', () => {
    expect(cn('a', false && 'b', null, undefined, 'c')).toBe('a c');
  });

  it('lets a later conflicting Tailwind utility win', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('bg-primary', 'bg-hover')).toBe('bg-hover');
  });
});

/**
 * The app's `text-9` … `text-13` are font sizes declared in `main.css`. tailwind-merge decides a
 * class's conflict group from its prefix, and knew nothing about them, so they fell into the
 * group that accepts anything after `text-` — the text COLOUR group — and a size beside a colour
 * silently lost one of the pair.
 *
 * It shipped twice, in both directions: an `xs` danger Button rendering in the ordinary
 * foreground (its recipe's `text-11` ate `text-error`) and six MCP snippet tabs rendering at the
 * inherited size (a newly added `text-foreground-tertiary` ate their `text-10`). Neither warns.
 * `.wiki/pitfalls/tailwind-merge-eats-the-text-size.md` has the history.
 */
describe('cn — the custom font sizes', () => {
  /** The bug, in the direction that cost the snippet tabs their size. */
  it('keeps a custom size next to a text colour', () => {
    expect(cn('text-10', 'text-foreground-tertiary')).toBe('text-10 text-foreground-tertiary');
  });

  /** And in the direction that cost the review banner its colour. */
  it('keeps a text colour next to a custom size', () => {
    expect(cn('text-11 font-medium', 'text-error')).toBe('text-11 font-medium text-error');
  });

  it.each(['9', '10', '11', '12', '13'])('registers text-%s, not just the two that bit', (size) => {
    expect(cn(`text-${size}`, 'text-foreground')).toBe(`text-${size} text-foreground`);
  });

  /**
   * The other half of registering them: they are sizes, so two of them DO conflict, and so does
   * one of them against a stock Tailwind size. Without this the extension could have been written
   * as a suppression rather than a classification and nothing would have noticed.
   */
  it('still resolves one custom size against another', () => {
    expect(cn('text-10', 'text-12')).toBe('text-12');
  });

  it('resolves a custom size against a stock one, in both orders', () => {
    expect(cn('text-xs', 'text-11')).toBe('text-11');
    expect(cn('text-11', 'text-xs')).toBe('text-xs');
  });

  /**
   * `text-foreground` and `text-error` are colours whichever way round they go — the extension
   * must not have widened the size group into anything that merely starts with a digit-free
   * `text-`.
   */
  it('leaves colour-against-colour alone', () => {
    expect(cn('text-foreground', 'text-error')).toBe('text-error');
  });
});
