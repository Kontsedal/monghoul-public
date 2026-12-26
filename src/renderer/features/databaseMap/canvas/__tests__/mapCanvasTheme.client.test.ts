/**
 * React Flow's stylesheet follows the system's colour scheme, and its dot layer paints an opaque
 * background over the canvas. happy-dom resolves neither, so this reads the two stylesheets.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { describe, expect, it } from 'vitest';

const ours = readFileSync(
  join(REPO_ROOT, 'src/renderer/features/databaseMap/canvas/mapCanvas.css'),
  'utf8'
);
const library = readFileSync(join(REPO_ROOT, 'node_modules/@xyflow/react/dist/base.css'), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.\\]/g, '\\$&');
  return new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
}

describe('the Database Map canvas', () => {
  it('gives the dot layer the background of the theme, not of the system', () => {
    // If the library renames the variable, the map would fall back to its own colour again.
    expect(rule(library, '.react-flow__background')).toContain('var(--xy-background-color,');
    expect(rule(ours, '.map-canvas .react-flow')).toContain(
      '--xy-background-color: var(--color-background);'
    );
  });

  it('takes the colour scheme of the theme', () => {
    expect(rule(ours, '.map-canvas .react-flow')).toContain('color-scheme: inherit;');
  });
});
