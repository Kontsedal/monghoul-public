import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RENDERER_SRC } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

/**
 * Every animation the renderer names stops under `prefers-reduced-motion: reduce`.
 *
 * Five custom animations had a block of their own, and 17 `animate-spin` and 8 `animate-pulse`
 * sites had nothing, nor did the loader, the command palette's entrance or six popovers that wrote
 * `context-menu-in` in an inline `style`. An inline animation cannot be answered from CSS, so
 * none is allowed. A class is answered when a reduced-motion block names it, or when each site
 * that uses it says `motion-safe:` or `motion-reduce:animate-none` itself.
 */

function filesUnder(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__') out.push(...filesUnder(path, ext));
    } else if (ext.test(name) && !name.endsWith('.stories.tsx')) out.push(path);
  }
  return out;
}

const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** The bodies of the `@media` blocks whose query matches, by brace counting. */
function mediaBlocks(css: string, query: RegExp): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(/@media\s*\(([^)]*)\)\s*\{/g)) {
    if (!query.test(match[1] ?? '')) continue;
    let depth = 1;
    let i = (match.index ?? 0) + match[0].length;
    const start = i;
    while (depth > 0 && i < css.length) {
      if (css[i] === '{') depth++;
      if (css[i] === '}') depth--;
      i++;
    }
    blocks.push(css.slice(start, i - 1));
  }
  return blocks;
}

const CSS = filesUnder(RENDERER_SRC, /\.css$/).map((path) => ({
  path: relative(RENDERER_SRC, path),
  text: withoutComments(readFileSync(path, 'utf8'))
}));
const SOURCES = filesUnder(RENDERER_SRC, /\.tsx?$/).map((path) => ({
  path: relative(RENDERER_SRC, path),
  text: withoutComments(readFileSync(path, 'utf8'))
}));
const REDUCED = CSS.flatMap((file) => mediaBlocks(file.text, /prefers-reduced-motion:\s*reduce/));

/**
 * A transition names the properties that change. `transition-all` animated whatever moved, layout
 * included: the dialog's width when a modal changed size, a field's padding. 30 sites had it.
 */
describe('every transition names its properties', () => {
  it('uses no transition-all and no `transition: all`', () => {
    const files = [...SOURCES, ...CSS]
      .filter((file) => /\btransition-all\b|transition:\s*all\b/.test(file.text))
      .map((file) => file.path);
    expect(files).toEqual([]);
  });
});

describe('every animation has a reduced-motion answer', () => {
  it('writes no animation in an inline style', () => {
    const inline = SOURCES.filter((file) => /animation:\s*['"`]/.test(file.text)).map(
      (f) => f.path
    );
    expect(inline).toEqual([]);
  });

  it('answers each animate-* class the renderer uses', () => {
    const sites = new Map<string, string[]>();
    for (const file of SOURCES) {
      for (const line of file.text.split('\n')) {
        for (const m of line.matchAll(/(^|[\s'"`:])(animate-(?!none\b)[a-z0-9-]+)/g)) {
          const name = m[2] as string;
          const guarded =
            line.includes(`motion-safe:${name}`) || line.includes('motion-reduce:animate-none');
          if (!guarded) sites.set(name, [...(sites.get(name) ?? []), file.path]);
        }
      }
    }
    // The guard on the guard: the scan sees the two Tailwind loops the app uses most.
    expect([...sites.keys()]).toEqual(expect.arrayContaining(['animate-spin', 'animate-pulse']));
    const unanswered = [...sites.keys()].filter(
      (name) => !REDUCED.some((block) => block.includes(`.${name}`))
    );
    expect(unanswered).toEqual([]);
  });

  it('answers each CSS rule that runs an animation', () => {
    const unanswered: string[] = [];
    for (const file of CSS) {
      // Rules inside a motion query are already an answer, or only run when motion is wanted.
      let rest = file.text;
      for (const query of [/prefers-reduced-motion/]) {
        for (const block of mediaBlocks(rest, query)) rest = rest.replace(block, '');
      }
      for (const m of rest.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = (m[1] ?? '').trim();
        if (!/(^|;|\s)animation:\s*(?!none)/.test(m[2] ?? '') || selector.startsWith('@')) continue;
        for (const one of selector.split(',').map((s) => s.trim())) {
          if (!REDUCED.some((block) => block.includes(one))) unanswered.push(`${file.path} ${one}`);
        }
      }
    }
    expect(unanswered).toEqual([]);
  });
});
