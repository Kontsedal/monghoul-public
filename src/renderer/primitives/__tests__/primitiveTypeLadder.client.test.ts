import { readSource, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * The three form primitives' size ladder, pinned — because it had inverted and nothing noticed.
 *
 * `Button`'s `xs` was `text-11` and its `sm` was `text-xs`, which the resolver makes 10px, so the
 * ladder read 11 / 10 / 12: `xs` rendered a pixel LARGER than `sm`. Every size-differentiated
 * control in the app inherits from these three, and the mismatch was invisible for two reasons —
 * a pixel is hard to see, and the two font-size families involved resolve to the SAME pixels at
 * the stock 14px base.
 *
 * That second reason is what this file really guards. `text-9`…`text-13` are derived from the
 * theme's base size (`resolver.ts` computes each as `round(base × N/14)`), while Tailwind's
 * `text-xs`/`text-sm` are independent theme fields the resolver copies through verbatim. At 14px
 * `text-xs` and `text-10` are both 10px; at a 16px base `text-10` becomes 11px and `text-xs` stays
 * 10px. So a ladder that mixes the families is correct at exactly one theme and wrong at the rest,
 * and no rendered test can see it — happy-dom computes no styles.
 *
 * A grep, then, and a deliberate one: the thing being protected is a CONVENTION, and a convention
 * is only real if breaking it fails somewhere.
 */
const SIZES = ['xs', 'sm', 'md'] as const;

/** The numeric utility each size must carry, in ascending order — never descending. */
const LADDER: Record<(typeof SIZES)[number], number> = { xs: 10, sm: 10, md: 12 };

const PRIMITIVES = {
  Button: 'src/renderer/primitives/form/button/index.tsx',
  Input: 'src/renderer/primitives/form/input/index.tsx',
  Select: 'src/renderer/primitives/form/select/index.tsx'
} as const;

/**
 * The `size` recipe line for one size name, wherever the file spells it.
 *
 * The leading boundary keeps `xs` from matching inside a longer key, and is written `[^A-Za-z]`
 * rather than `\s` because a template literal eats a single backslash before it ever reaches
 * `RegExp` — `[\s{]` in a backtick string is the character class `[s{]`, which matched nothing
 * and made all eight cases fail on their first run.
 */
/** Every `<size>: '…'` recipe of the parse, in source order: a comment does not count. */
function recipesIn(file: SourceFile, size: string): string[] {
  return [...file.nodes()]
    .filter(
      (node) =>
        node.type === 'Property' &&
        node.key?.name === size &&
        node.value?.type === 'Literal' &&
        typeof node.value.value === 'string'
    )
    .map((node) => node.value.value as string);
}

function recipeFor(file: SourceFile, size: string): string {
  const recipe = recipesIn(file, size)[0];
  if (!recipe) throw new Error(`no "${size}:" recipe found in ${file.name}`);
  return recipe;
}

describe('the form primitives share one size ladder', () => {
  const sources = Object.fromEntries(
    Object.entries(PRIMITIVES).map(([name, path]) => [name, readSource(path)])
  ) as Record<keyof typeof PRIMITIVES, SourceFile>;

  it('reads the first recipe in the code, not one in a comment', () => {
    const planted = sampleSource(
      'src/renderer/x.ts',
      "// xs: 'text-xs h-6'\nconst size = { xs: 'h-6 text-10', sm: 'h-7 text-10' };"
    );
    expect(recipeFor(planted, 'xs')).toBe('h-6 text-10');
  });

  it.each(Object.keys(PRIMITIVES) as Array<keyof typeof PRIMITIVES>)(
    '%s gives every size the numeric family, never Tailwind’s',
    (name) => {
      for (const size of SIZES) {
        const recipe = recipeFor(sources[name], size);
        expect(recipe, `${name}.${size}`).toMatch(/\btext-(9|10|11|12|13)\b/);
        expect(recipe, `${name}.${size} mixes the two font-size families`).not.toMatch(
          /\btext-(xs|sm|base|lg)\b/
        );
      }
    }
  );

  it.each(Object.keys(PRIMITIVES) as Array<keyof typeof PRIMITIVES>)(
    '%s never makes a smaller size name render LARGER text',
    (name) => {
      const sizes = SIZES.map((size) => {
        const px = recipeFor(sources[name], size).match(/\btext-(9|10|11|12|13)\b/);
        return Number(px?.[1]);
      });
      for (let i = 1; i < sizes.length; i++) {
        expect(sizes[i]!, `${name}: ${SIZES[i]} against ${SIZES[i - 1]}`).toBeGreaterThanOrEqual(
          sizes[i - 1]!
        );
      }
    }
  );

  it('gives the three primitives the SAME type at each shared size name', () => {
    for (const size of SIZES) {
      const perPrimitive = Object.keys(PRIMITIVES).map((name) => {
        const recipe = recipeFor(sources[name as keyof typeof PRIMITIVES], size);
        return Number(recipe.match(/\btext-(9|10|11|12|13)\b/)?.[1]);
      });
      expect(new Set(perPrimitive).size, `size "${size}" differs across the primitives`).toBe(1);
      expect(perPrimitive[0], `size "${size}"`).toBe(LADDER[size]);
    }
  });

  it('gives the three primitives the same HEIGHT at each shared size name', () => {
    // The heights already agreed and the type did not, which is what made the mismatch hard to
    // see: two controls the same height in one row, set a pixel apart.
    for (const size of SIZES) {
      const heights = Object.keys(PRIMITIVES).map(
        (name) =>
          recipeFor(sources[name as keyof typeof PRIMITIVES], size).match(/\bh-(\d+)\b/)?.[1]
      );
      expect(new Set(heights).size, `size "${size}" differs in height`).toBe(1);
    }
  });
});

/**
 * `SegmentedGroup` is on the same ladder, and its `size` is split across TWO recipes.
 *
 * That is not an accident of style: `box-sizing: border-box` accounts for an element's own
 * border only, so a height on the segments of a bordered group overshoots by the group's border
 * top and bottom. The height belongs on the GROUP and the type on the SEGMENT, which is the fix
 * `dateHelper.view.tsx` carried before the primitive existed. `recipeFor` above reads the first
 * `xs: '…'` it finds, so this block reads both and says which is which.
 *
 * What it holds: the group's heights are `Button`'s heights, and the segment's type is
 * `Button`'s type. A segmented control stands in a row with a field constantly, and the ten
 * hand-rolled copies it replaced measured 22, 23.5, 24, 27 and 28px.
 */
describe('SegmentedGroup shares the same ladder across its two recipes', () => {
  const SEGMENTED = 'src/renderer/primitives/form/segmentedGroup/index.tsx';
  const source = readSource(SEGMENTED);
  const button = readSource(PRIMITIVES.Button);

  /** Every `<size>: '…'` recipe in source order — the group's first, the segment's second. */
  const recipesFor = (size: string) => recipesIn(source, size);

  it.each(SIZES)('%s puts the height on the group and the type on the segment', (size) => {
    const [groupRecipe, segmentRecipe] = recipesFor(size);
    expect(groupRecipe, `group.${size}`).toMatch(/\bh-\d+\b/);
    expect(groupRecipe, `group.${size} sizes type as well as height`).not.toMatch(/\btext-/);
    expect(segmentRecipe, `segment.${size}`).toMatch(/\btext-(9|10|11|12|13)\b/);
    expect(segmentRecipe, `segment.${size} sizes height as well as type`).not.toMatch(/\bh-\d+\b/);
  });

  it.each(SIZES)('%s takes Button’s height and Button’s type', (size) => {
    const [groupRecipe, segmentRecipe] = recipesFor(size);
    const buttonRecipe = recipeFor(button, size);
    expect(groupRecipe?.match(/\bh-\d+\b/)?.[0], `height at "${size}"`).toBe(
      buttonRecipe.match(/\bh-\d+\b/)?.[0]
    );
    expect(segmentRecipe?.match(/\btext-\d+\b/)?.[0], `type at "${size}"`).toBe(
      buttonRecipe.match(/\btext-\d+\b/)?.[0]
    );
  });

  it('never mixes the two font-size families, for the same reason as the three above', () => {
    for (const size of SIZES) {
      expect(recipesFor(size)[1], `segment.${size}`).not.toMatch(/\btext-(xs|sm|base|lg)\b/);
    }
  });
});
