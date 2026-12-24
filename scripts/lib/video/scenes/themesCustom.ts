/**
 * The same window through four built-in themes, then a custom one built from one brand colour.
 * A populated collection tab is open, so the editor, the type badges and the chrome all recolour.
 */
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/** Four of the eleven: dark, then light, then two darks unlike each other. */
const WALK = [
  { id: 'arctic-light', beat: 'light, and it means it' },
  { id: 'nord-aurora', beat: 'nord' },
  { id: 'ember-glow', beat: 'ember glow' },
  { id: 'catppuccin-mocha', beat: 'catppuccin mocha' }
];

/**
 * The custom theme's seed. Far from every built-in, and the brand is far from the background, or
 * the generated accents come back muddy. The text colour stays on Auto.
 */
const SEED = { brand: '#f0a842', style: 'tonal', background: '#12211c' };

/** A radio or style tile by its visible label; the input is a 1px `sr-only` box. */
const option = (id: string) => `${test(id)} + label`;

const THEME_NAME = 'Amber Pine';

export default defineScene({
  id: 'themes-custom',
  description: 'Walk the built-in themes over one workspace, then build one from a brand colour',
  server: 'demo',
  posterAtSec: 36,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Production',
      uri: DEMO_URI,
      databases: DEMO_DATABASES,
      autoRunOnOpen: true
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, DB);
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId), encodeTreeId('db', connectionId, DB)]
    });
    return { connectionId };
  },

  async act({ a, state, page }) {
    const collection = test(
      `tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`
    );

    a.beat('a workspace to look at');
    await a.click(collection, { double: true });
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 1200 });

    // Every switch closes the menu, so it is reopened each time.
    for (const step of WALK) {
      a.beat(step.beat);
      await a.click(test('footer-theme-btn'));
      await a.waitFor(test(`theme-option-${step.id}`), { settle: 500 });
      await a.click(test(`theme-option-${step.id}`));
      await a.read(1700);
    }

    a.beat('or build your own');
    await a.click(test('footer-theme-btn'));
    await a.waitFor(test('theme-customize-btn'), { settle: 500 });
    await a.click(test('theme-customize-btn'));
    await a.waitFor(test('theme-editor-panel'), { settle: 900 });

    // The drawer opens as a library; the generate form is behind New theme.
    await a.click(test('theme-new'));
    await a.waitFor(test('theme-generate'), { settle: 500 });

    // Typed, not picked from the wheel: a hex is legible on camera. Live preview repaints as it
    // goes.
    a.beat('one brand colour, and the app follows');
    await a.click(test('theme-color-Brand'));
    await a.key('Control+a');
    await a.type(SEED.brand, { medianMs: 130, typoRate: 0 });
    await a.read(1400);

    // Dark first, explicitly: the base otherwise follows the headless browser's preference.
    a.beat('pick a base and a style by eye');
    await a.click(option('theme-base-dark'));
    await a.read(700);
    await a.click(option(`theme-style-${SEED.style}`));
    await a.read(1400);

    // The background sits behind More options; the text colour is solved against it.
    a.beat('or bring your own background');
    await a.click(`${test('theme-more-options')} summary`);
    await a.read(500);
    await a.click(`${test('theme-surfaces')} [role="combobox"]`);
    await a.click(test('theme-surfaces-option-custom'));
    await a.click(test('theme-color-Background'));
    await a.key('Control+a');
    await a.type(SEED.background, { medianMs: 130, typoRate: 0 });
    await a.read(1600);

    a.beat('keep it, and refine every colour');
    await a.click(test('theme-generate'));
    await a.read(2600);

    // Hue moves every colour. PageUp steps a tenth of the range, so three presses turn about
    // 108 degrees. The click focuses the slider at its centre, zero, so nothing jumps.
    a.beat('or turn every colour at once');
    await a.click(test('theme-adjust-hue'));
    for (let i = 0; i < 3; i++) {
      await a.key('PageUp');
      await a.read(500);
    }
    await a.read(1400);
    // Back to the generated hues — the walk continues from what the seed made.
    await a.click(test('theme-adjust-reset'));
    await a.read(900);

    a.beat('every token is still yours');
    await a.click(test('theme-color-primary'));
    await a.key('Control+a');
    await a.type('#7fd6a6', { medianMs: 130, typoRate: 0 });
    await a.read(1800);

    a.beat('name it');
    await a.click(test('theme-editor-name'));
    await a.key('Control+a');
    await a.type(THEME_NAME, { medianMs: 140, typoRate: 0 });
    await a.read(700);

    await a.click(test('theme-editor-save'));

    await a.read(1400);

    // The theme menu's CUSTOM section proves the save. The footer label is not used: it shows a
    // stale name after a rename.
    a.beat('and it is yours, beside the eleven');
    await a.click(test('footer-theme-btn'));
    await page.waitForSelector('text=CUSTOM', { timeout: 15_000 });

    // The list caps at 400px, so CUSTOM is below the fold: scroll to it.
    await a.read(900);
    await a.scroll(test('theme-menu-list'), 260);
    await a.read(2600);
  }
});
