import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { RENDERER_SRC, readRendererSource } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

/**
 * The modal floor's tests assert class strings, and the CSS behind them needs a test too. With
 * `--container-modal-floor` renamed or removed, Tailwind emits nothing for
 * `@max-modal-floor/modal:`, and every class assertion still passes. This builds `main.css` with
 * the two classes the rule stands on and finds the container query they compile to.
 */
describe('the modal floor in the built CSS', () => {
  it('compiles the modal container and its 24rem query', async () => {
    const assets = join(RENDERER_SRC, 'assets');
    const compiler = await compile(readRendererSource('assets/main.css'), {
      base: assets,
      onDependency: () => {}
    });
    const css = compiler.build(['@container/modal', '@max-modal-floor/modal:flex-wrap']);

    expect(css).toContain('container-name: modal');
    const query =
      /@container modal \(width < 24rem\) \{\s*\.\\@max-modal-floor\\\/modal\\:flex-wrap/;
    expect(css).toMatch(query);
  }, 30_000);
});
