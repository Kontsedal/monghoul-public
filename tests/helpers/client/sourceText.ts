import { join } from 'node:path';
import { type Node, readSource, readSources, type SourceFile } from '@tests/helpers/sourceCode';

/**
 * The renderer source, for the handful of client tests that hold a rule no render can show.
 *
 * Those tests exist because a few properties are invisible at runtime: whether a bridge push sits
 * in a `useLayoutEffect` or a passive `useEffect` (the push-phase gates: a passive push of a value
 * a render-time computed reads is a one-frame-stale bug that no assertion on the rendered output
 * can see), and whether any file still dispatches a `window` CustomEvent
 * (`eventBus.client.test.ts`). They read the parse of `tests/helpers/sourceCode.ts`, so a comment
 * never counts.
 *
 * A client test may sit anywhere, so the path comes from the project root: vitest runs with the
 * repo root as cwd.
 */
export const RENDERER_SRC = join(process.cwd(), 'src', 'renderer');

/** A renderer file by its path relative to `src/renderer`, parsed on first use. */
export function readRendererFile(relativePath: string): SourceFile {
  return readSource(`src/renderer/${relativePath}`);
}

/** Every `.ts` and `.tsx` file of the renderer, stories and declarations left out. */
export function rendererFiles(): SourceFile[] {
  return readSources('src/renderer').filter((file) => !file.name.endsWith('.stories.tsx'));
}

/** The text of a renderer file, for a test that reads a CSS file or a value, not a rule. */
export function readRendererSource(relativePath: string): string {
  return readRendererFile(relativePath).text;
}

const EFFECTS: Record<string, 'layout' | 'passive'> = {
  useLayoutEffect: 'layout',
  'React.useLayoutEffect': 'layout',
  useEffect: 'passive',
  'React.useEffect': 'passive'
};

/**
 * The effect a bridge's push at `needle` sits in: `layout` when the innermost effect call around
 * its first place in the code is a `useLayoutEffect`, `passive` for a `useEffect`, `none` when no
 * effect holds it, and null when the code has no `needle`. A comment does not count. A passive
 * push of a value a render reads shows the old value for one frame.
 */
export function pushPhaseOf(
  file: SourceFile,
  needle: string
): 'layout' | 'passive' | 'none' | null {
  const at = file.code.indexOf(needle);
  if (at === -1) return null;
  let phase: 'layout' | 'passive' | 'none' = 'none';
  let width = Number.POSITIVE_INFINITY;
  for (const site of file.callSites()) {
    const effect = EFFECTS[site.name];
    if (!effect) continue;
    // The call spans from its callee to its last argument.
    const last: Node | undefined = site.args.at(-1);
    const start = site.callee.start;
    const end = last ? last.end : site.callee.end;
    if (start <= at && at < end && end - start < width) {
      width = end - start;
      phase = effect;
    }
  }
  return phase;
}
