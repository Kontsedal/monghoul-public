/**
 * The typed bus's exit criterion, as a test instead of a claim: the app has **zero `window`
 * traffic**.
 *
 * A `window.dispatchEvent(new CustomEvent(...))` with no listener throws nothing, types nothing
 * and lints clean, so a dispatch left behind after its listener moved is a silent no-op. Only a
 * scan of the code catches it.
 *
 * The scan is deliberately narrow: `window.dispatchEvent(new CustomEvent(...))`, i.e. app-level
 * messaging. Synthesising a *real* DOM event (`KeyboardEvent`, `Event('resize')`) is out of
 * scope, because genuine DOM events stay DOM events, and tests may dispatch anything they like.
 */
import { createAppEvents } from '@renderer/platform/events';
import { rendererFiles } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

const files = rendererFiles();
const short = (file: SourceFile, line: number) =>
  `${file.name.slice('src/renderer/'.length)}:${line}`;

/** Each `window.dispatchEvent(new CustomEvent(…))` in the code, by line. */
const customDispatches = (file: SourceFile) =>
  file
    .callSites()
    .filter(
      (site) =>
        site.name === 'window.dispatchEvent' &&
        site.args[0]?.type === 'NewExpression' &&
        site.args[0].callee?.name === 'CustomEvent'
    )
    .map((site) => site.line);

/** Each `addEventListener('<name>', …)` in the code, with the event it listens to. */
const listeners = (file: SourceFile) =>
  file
    .callSites()
    .filter((site) => site.name.endsWith('addEventListener') && site.args[0]?.type === 'Literal')
    .map((site) => ({ line: site.line, event: String(site.args[0]?.value) }));

/** Kebab-case app events (`navigate-to-collection`) map to camelCase emitters. */
const emitterOf = (event: string) => event.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

describe('the typed bus is the only app-level event channel', { timeout: 30_000 }, () => {
  it('has no window CustomEvent dispatches left in the renderer', () => {
    const offenders = files.flatMap((file) =>
      customDispatches(file).map((line) => short(file, line))
    );
    expect(offenders, 'emit on `useAppEvents()` / `ctx.deps.events` instead').toEqual([]);
  });

  it('still has no window listeners for the events it carries', () => {
    // The other half of the same invariant: a *listener* left on `window` would be just
    // as silent, and re-adding one is how a half-migration comes back.
    const eventNames = Object.keys(createAppEvents());
    const offenders = files.flatMap((file) =>
      listeners(file)
        .filter(({ event }) => eventNames.includes(emitterOf(event)))
        .map(({ line, event }) => `${short(file, line)} → ${event}`)
    );
    expect(offenders, 'subscribe with `events.<name>.on(...)` instead').toEqual([]);
  });

  it('the control: the scan reads the DOM listeners the renderer does add', () => {
    const events = new Set(files.flatMap((file) => listeners(file).map(({ event }) => event)));
    expect(events.has('keydown')).toBe(true);
    expect(Object.keys(createAppEvents()).length).toBeGreaterThan(3);
  });

  it('the checks catch a planted dispatch and listener, and skip a comment and a DOM event', () => {
    const name = emitterOf('navigate-to-collection');
    const planted = sampleSource(
      'src/renderer/x.ts',
      [
        "window.dispatchEvent(new CustomEvent('navigate-to-collection'));",
        "// window.dispatchEvent(new CustomEvent('x'));",
        "window.dispatchEvent(new KeyboardEvent('keydown'));",
        "window.addEventListener('navigate-to-collection', handler);"
      ].join('\n')
    );
    expect(customDispatches(planted)).toEqual([1]);
    expect(listeners(planted)).toEqual([{ line: 4, event: 'navigate-to-collection' }]);
    expect(name).toBe('navigateToCollection');
  });
});
