import { cx } from 'class-variance-authority';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge, taught the app's five custom font sizes. `main.css` defines `text-9` to `text-13`
 * as `@utility` font sizes, which tailwind-merge would put in the text colour group, so `text-10`
 * and `text-foreground-tertiary` would conflict and the last would win silently
 * (`.wiki/pitfalls/tailwind-merge-eats-the-text-size.md`). This adds the five to the `font-size`
 * group. Keep the list in step with `main.css`'s `@utility text-N` blocks.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['9', '10', '11', '12', '13'] }]
    }
  }
});

/**
 * Merge class names with Tailwind-aware conflict resolution: `cx` handles conditional / array
 * class values (clsx-style) and `tailwind-merge` ensures a later conflicting utility wins — so a
 * component's default utilities can be overridden through its `className` prop.
 */
export function cn(...inputs: Parameters<typeof cx>): string {
  return twMerge(cx(...inputs));
}
