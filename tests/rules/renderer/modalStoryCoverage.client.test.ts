import { readSource, readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * Every modal in the registry has a scene somewhere in the catalog.
 *
 * `modals.stories.tsx` opens with the claim "Every modal in the registry, opened over the running
 * app", and nothing else keeps it true. A modal with no scene is a state nobody looks at
 * (`guides/ui-guide.md`).
 *
 * The catalog is read as a whole, not one file: `mcp` has scenes in `marketing.stories.tsx` as
 * well, and a rule pinned to one file would call it uncovered and push a duplicate scene into it.
 *
 * Not covered: whether the scene reaches the state worth looking at. `atlas-api-keys` has two
 * credential types behind one selector and needs two scenes, and one story would satisfy this
 * test. That stays judgement.
 */

/**
 * The registry's own maps, read rather than listed, so a new id fails this until it has a scene:
 * the windows that load at boot and the windows that load on their first open.
 */
function registryIds(): string[] {
  const registry = readSource('src/renderer/workspace/modals/registry.tsx');
  return [...registry.objectKeysOf('registry'), ...registry.objectKeysOf('viewLoaders')];
}

/** Every `modal('<id>', …)` call of a story file. */
const modalCalls = (file: SourceFile) =>
  file
    .callSites()
    .filter((site) => site.name === 'modal' && site.args[0]?.type === 'Literal')
    .map((site) => String(site.args[0]?.value));

/** Every `modal('<id>'` across the catalog. */
function storiedIds(): Set<string> {
  return new Set(readSources('src/renderer/stories', /\.stories\.tsx$/).flatMap(modalCalls));
}

describe('the modal catalog', () => {
  it('reads a registry that has entries', () => {
    // A guard on the guard: a silently empty result would make the real check below pass for
    // every id there is.
    expect(registryIds().length).toBeGreaterThan(20);
    expect(storiedIds().size).toBeGreaterThan(20);
  });

  it('has a scene for every modal in the registry', () => {
    const storied = storiedIds();
    expect(registryIds().filter((id) => !storied.has(id))).toEqual([]);
  });

  it('counts a scene by its modal() call, not by a comment', () => {
    const planted = sampleSource(
      'src/renderer/stories/x.stories.tsx',
      "// modal('ghost-modal')\nexport const A = scene({ open: modal('real-modal', {}) });"
    );
    expect(modalCalls(planted)).toEqual(['real-modal']);
  });
});
