/**
 * Showcase, segment 2: the editor follows the pipeline. `$group` invents `revenue`, and one line
 * later `$sort` offers it while the grouped-away fields stop being offered. `Ctrl+S` is filmed here
 * because this pipeline, typed flush left, is what the formatter visibly reflows.
 */
import type { Page } from 'playwright';
import type { Human } from '../../human';
import { defineScene, menuItem, test } from '../../scene';
import { startLoad } from './load';
import { arrangeWorkspace, DB } from './workspace';

/** What segment 1 left open, so the tab strip matches across the cut. */
const PRIOR_QUERY = "db.collection('orders')\n.find({ status: 'delivered', total: { $gt: 400 } })";

/** Four of the twelve themes, ordered so each looks far from the one before. */
const WALK = [
  { id: 'nord-aurora', beat: 'nord' },
  { id: 'arctic-light', beat: 'light, and it means it' },
  { id: 'rose-pine', beat: 'rose pine' },
  { id: 'midnight-ocean', beat: 'midnight ocean' }
];

/** The New theme form gets one colour, the brand; the editor changes the rest after a hover. */
const SEED = { brand: '#fe8019', style: 'balanced' } as const;

/**
 * The two colours changed in the editor, by token. With the seed they give the film's theme: an
 * orange brand on a charcoal ground with a lime accent.
 */
const EDITS = [
  { token: 'background', hex: '#282828' },
  { token: 'accent', hex: '#b8bb26' }
] as const;

/** The tokens hovered in the editor, each for about two pulses of the highlight. */
const HOVERS = ['primary', 'background'] as const;

const THEME_NAME = 'Campfire';

/** Two preset swatches far from the orange. Violet first, because the walk ends near sky. */
const PRESETS = ['#8b5cf6', '#0ea5e9'] as const;

/** The style tiles walked, ending on Balanced, which the finale keeps. */
const STYLE_WALK = ['vibrant', 'soft', 'mono', SEED.style] as const;

/** A tile or a segment is a hidden radio input; the visible target is the label after it. */
const option = (id: string) => `${test(id)} + label`;

async function typeColour(a: Human, label: string, hex: string): Promise<void> {
  await a.click(test(`theme-color-${label}`));
  await a.key('Control+a');
  await a.type(hex, { medianMs: 120, typoRate: 0 });
  await a.read(900);
}

/**
 * Consolas ships with Windows, and the picker lists only families `document.fonts.check` can
 * render. The default `JetBrains Mono` is drawn by a fallback here, so the change is visible.
 */
const EDITOR_FONT = 'Consolas';

/** The tab is renamed, and the favourite with it. */
const FAVOURITE_NAME = 'Revenue by payment method';

const PIPELINE = {
  open: "db.collection('orders').aggregate([",
  match: "{ $match: { status: 'delivered' } },",
  /** Payment method has five values: enough rows for a chart. */
  groupHead: "{ $group: { _id: '$payment.",
  groupTail: "revenue: { $sum: '$total' } } },",
  /** Stops at `rev`, the point of the segment. */
  sortHead: '{ $sort: { rev',
  sortTail: ': -1 } }'
};

export default defineScene({
  id: 'showcase-work',
  description: 'Showcase 2 — a pipeline the editor follows, the workspace arranged, and made yours',
  server: 'demo',
  viewport: { width: 1440, height: 900 },
  pace: { pointer: 0.5, typing: 0.9 },
  /**
   * A fresh monitor has no samples, so the cut would read as a restart. Nine seconds of pre-roll
   * builds the history segment 1 ended with; the encoder trims it.
   */
  settleMs: 9000,

  // No em dashes: the captions are burned into a video on a site whose copy rules ban them.
  captions: {
    'reach for anything': 'Ctrl+K finds any tab, collection or command.',
    'build a pipeline': 'Write an aggregation pipeline in the editor.',
    'nested paths too': 'Nested fields are suggested too.',
    'the field the stage invented': 'It suggests revenue, which the stage above created.',
    // One line for both beats: 1.3s apart, two captions would merge.
    'format it': 'Format it with one key, then run it.',
    'read it as a chart': 'See the result as a chart.',
    'carry it to the edge': 'Drag a tab to the edge.',
    'and the workspace splits': 'The window splits where you drop it.',
    'keep the query': 'Save the query for next time.',
    'rename it': 'Rename the tab, and the saved query follows.',
    'file it away': 'Drag it into a folder.',
    'and the table beside it': 'Code, table and chart, all on one screen.',
    'move the chart across': null,
    'fullscreen it to the tab': 'Expand a result to fill the whole tab.',
    'into the split': 'Drag a tab to the edge to split the window.',
    'run it here': 'Your query and your cluster, side by side.',
    // One line for the whole theme walk.
    'or look at it differently': 'Switch between built-in themes in one click.',
    'or build your own': 'Or make your own from one colour.',
    'pick a preset': null,
    'try a style': 'Try a style, and the whole app changes.',
    'or type the exact one': 'Or type the exact colour you want.',
    'where a colour is used': 'Hover a colour to see where the app uses it.',
    'change any colour': 'Then change any colour by hand.',
    'drain it, or push it': 'One slider tunes the whole theme.',
    'your font': 'Pick your editor font and size.',
    'name it': null,
    yours: 'Monghoul. Your data, your workspace.'
  },

  async arrange({ trpc }) {
    const workspace = await arrangeWorkspace(trpc);

    // The three tabs segment 1 left, in its order, with the monitor active and full width, so the
    // tab strip matches across the cut.
    const worked = (await trpc.tab.addQuery.mutate({
      connectionId: workspace.connectionId,
      dbName: DB,
      code: PRIOR_QUERY,
      title: `Production:${DB}:orders`
    })) as { id: string };
    await trpc.tab.openDatabaseMap.mutate({
      connectionId: workspace.connectionId,
      dbName: DB,
      title: `Map: ${DB}`
    });
    const monitor = (await trpc.tab.addClusterMonitor.mutate({
      connectionId: workspace.connectionId,
      title: 'Monitor: Production',
      pollIntervalMs: 1000
    })) as { id: string };
    await trpc.tab.activate.mutate({ id: monitor.id });

    // Started before the browser, so traffic is steady by the first frame, as in segment 1.
    const load = await startLoad();
    return { ...workspace, monitorTabId: monitor.id, workedTabId: worked.id, load };
  },

  async cleanup(state) {
    await state.load.stop();
  },

  async act({ a, page, state }) {
    a.beat('reach for anything');
    await a.read(1100);
    await a.key('Control+k');
    await a.waitFor(test('command-palette'), { settle: 800 });
    await a.type('orders', { medianMs: 130, typoRate: 0 });
    await a.read(1100);
    await a.key('Enter');
    await a.waitFor(test('query-execution-time'), { timeoutMs: 45_000, settle: 1000 });

    // A tab opened from the palette runs the collection's scaffold query, so it is populated.
    a.beat('build a pipeline');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.type(PIPELINE.open, { typoRate: 0 });
    await a.newline();
    await a.type(PIPELINE.match, { medianMs: 100, typoRate: 0 });
    await a.newline();

    // `payment` is an object, and the editor read its keys off the documents.
    a.beat('nested paths too');
    await a.type(PIPELINE.groupHead, { typoRate: 0 });
    await a.key('Control+Space');
    await a.read(1300);
    await a.type('method', { medianMs: 110, typoRate: 0 });
    await a.read(400);
    await a.key('Tab');
    await a.type("', ", { typoRate: 0 });
    await a.type(PIPELINE.groupTail, { medianMs: 100, typoRate: 0 });
    await a.newline();

    // The long hold: `revenue` is not a field of `orders`; the line above invented it.
    a.beat('the field the stage invented');
    await a.type(PIPELINE.sortHead, { typoRate: 0 });
    await a.key('Control+Space');
    await a.read(2000);
    await a.key('Tab');
    await a.type(PIPELINE.sortTail, { medianMs: 100, typoRate: 0 });
    await a.key('Escape');
    await a.read(500);

    a.beat('format it');
    await a.key('Control+s');
    await a.read(1200);

    a.beat('run the pipeline');
    await a.key('Control+Enter');
    await a.waitFor(test('query-execution-time'), { settle: 1200 });
    await a.read(1200);

    // `chart-display` is the rendered chart; the chart tab shows whenever charting is possible.
    a.beat('read it as a chart');
    await a.click(test('result-view-chart'));
    await a.waitFor(test('chart-editor'), { settle: 1000 });

    // The pickers read this result's fields, so `revenue` is offered here too.
    await pickField(a, 'chart-field-x', '_id');
    await pickField(a, 'chart-field-y-0', 'revenue');
    await a.read(700);

    await a.click(test('chart-save'));
    await page.waitForSelector(`${test('chart-display')}:visible`, { timeout: 20_000 });
    await a.read(2200);

    //
    // The monitor moves to half the room: the same panels reflow instead of clipping.
    a.beat('into the split');
    const monitorTab = state.monitorTabId;
    const box = await page.locator(test(`tab-${monitorTab}`)).boundingBox();
    if (!box) throw new Error('the monitor tab has no box');

    // 45px from the edge, inside `splitZones.ts`'s 96px EDGE_BAND_PX. The middle would be a move.
    await a.dragBy(
      test(`tab-${monitorTab}`),
      1395 - (box.x + box.width / 2),
      430 - (box.y + box.height / 2)
    );
    await page.locator(test('tab-bar')).nth(1).waitFor({ state: 'visible', timeout: 15_000 });
    await a.read(2200);

    // The left panel fell back to the query tab, which has no result after the move, so run it.
    // Click its editor first: the new right panel is active, and `query.execute` runs that tab.
    a.beat('run it here');
    await a.click(test('query-editor'));
    await a.key('Control+Enter');
    await page.waitForSelector(`${test('chart-display')}:visible`, { timeout: 20_000 });
    await a.read(2400);

    // The favourite takes the tab's title, so renaming the tab renames it.
    a.beat('keep the query');
    await a.click(`${test('query-favorite-btn')}:visible`);
    await a.waitFor(`${test('query-favorite-remove-btn')}:visible`, { settle: 800 });
    await a.read(1000);

    a.beat('rename it');
    const chartTab = await activeQueryTabId(page);
    await a.click(test(`tab-${chartTab}`), { double: true });
    await a.waitFor(test('tab-rename-input'), { settle: 400 });
    await a.key('Control+a');
    await a.type(FAVOURITE_NAME, { medianMs: 120, typoRate: 0 });
    await a.key('Enter');
    // Wait on the favourite's text: the sidebar renames it with the tab.
    await page.waitForSelector(
      `${test('sidebar-section-favorites')} :text-is("${FAVOURITE_NAME}")`,
      { timeout: 15_000 }
    );
    await a.read(1700);

    a.beat('file it away');
    const target = await page.locator(test(`sidebar-node-${state.weeklyFolderId}`)).boundingBox();
    const source = await page
      .locator(`${test('sidebar-section-favorites')} :text-is("${FAVOURITE_NAME}")`)
      .boundingBox();
    if (!target || !source) throw new Error('the sidebar did not arrive arranged');
    await a.dragBy(
      `${test('sidebar-section-favorites')} :text-is("${FAVOURITE_NAME}")`,
      target.x + target.width / 2 - (source.x + source.width / 2),
      target.y + target.height / 2 - (source.y + source.height / 2)
    );
    await a.read(2000);

    //
    // A theme mostly recolours the editor, the grid's value badges and a chart, so all three are
    // put on screen before the first theme.
    a.beat('and the table beside it');
    await a.click(test(`tab-${state.workedTabId}`));
    await a.read(600);
    await a.key('Control+Enter');
    await a.waitFor(`${test('query-execution-time')}:visible`, { settle: 1200 });
    await a.read(1400);

    // The middle of the other panel is a move: a split arms only in the outer 96px.
    a.beat('move the chart across');
    const chartBox = await page.locator(test(`tab-${chartTab}`)).boundingBox();
    if (!chartBox) throw new Error('the chart tab has no box');
    await a.dragBy(
      test(`tab-${chartTab}`),
      1150 - (chartBox.x + chartBox.width / 2),
      450 - (chartBox.y + chartBox.height / 2)
    );
    await a.read(1600);

    // Fullscreen the left panel's result to the tab, leaving the table, the code and the chart.
    a.beat('fullscreen it to the tab');
    await a.click(`${test('result-fullscreen-btn')}:visible`);
    await a.waitFor(test('context-menu'), { settle: 400 });
    await a.click(menuItem('tab'));
    await a.read(2000);

    a.beat('or look at it differently');
    for (const step of WALK) {
      await a.click(test('footer-theme-btn'));
      await a.waitFor(test(`theme-option-${step.id}`), { settle: 500 });
      a.beat(step.beat);
      await a.click(test(`theme-option-${step.id}`));
      await a.read(1500);
    }

    a.beat('or build your own');
    await a.click(test('footer-theme-btn'));
    await a.waitFor(test('theme-customize-btn'), { settle: 500 });
    await a.click(test('theme-customize-btn'));
    await a.waitFor(test('theme-editor-panel'), { settle: 900 });

    // The drawer opens as a library; the generate form is behind New theme.
    await a.click(test('theme-new'));
    await a.waitFor(test('theme-generate'), { settle: 500 });

    // Live preview repaints the whole app on every choice.
    a.beat('pick a preset');
    for (const hex of PRESETS) {
      await a.click(test(`theme-swatch-${hex.slice(1)}`));
      await a.read(1300);
    }

    a.beat('try a style');
    for (const style of STYLE_WALK) {
      await a.click(option(`theme-style-${style}`));
      await a.read(1100);
    }

    // Then the exact brand, typed. Dark is clicked rather than left to the OS preference.
    a.beat('or type the exact one');
    await typeColour(a, 'Brand', SEED.brand);
    await a.click(option('theme-base-dark'));
    await a.read(1000);

    await a.click(test('theme-generate'));
    await a.read(1800);

    // Hovering a swatch pulses its colour wherever the app uses it.
    a.beat('where a colour is used');
    for (const token of HOVERS) {
      await a.hover(test(`theme-color-swatch-${token}`), 2300);
    }

    a.beat('change any colour');
    for (const edit of EDITS) {
      await typeColour(a, edit.token, edit.hex);
    }
    await a.read(1200);

    // Saturation moves every colour. `dragBy` presses at the slider's centre (zero), so nothing
    // jumps; the track is about 190px for -100 to +100. Reset keeps the two token edits, because
    // a token edit becomes the sliders' base.
    a.beat('drain it, or push it');
    await a.dragBy(test('theme-adjust-saturation'), -80, 0);
    await a.read(1100);
    await a.dragBy(test('theme-adjust-saturation'), 70, 0);
    await a.read(1100);
    await a.click(test('theme-adjust-reset'));
    await a.read(1000);

    // Typography opens by default; aiming at the font field scrolls back up to it.
    a.beat('your font');
    await a.click(test('theme-font-editor'));
    await a.waitFor(test('theme-font-editor-menu'), { settle: 500 });
    await a.type(EDITOR_FONT, { medianMs: 110, typoRate: 0 });
    await a.read(600);
    await a.click(test(`theme-font-editor-option-${EDITOR_FONT}`));
    await a.read(1400);

    // Each ArrowUp applies at once, so the query grows a point at a time.
    await a.click(test('theme-font-size-editor'));
    for (let i = 0; i < 3; i++) {
      await a.key('ArrowUp');
      await a.read(450);
    }
    await a.read(1200);

    a.beat('name it');
    await a.click(test('theme-editor-name'));
    await a.key('Control+a');
    await a.type(THEME_NAME, { medianMs: 130, typoRate: 0 });
    await a.read(600);
    await a.click(test('theme-editor-save'));
    await a.read(1400);

    // Close the panel so the final hold shows the workspace.
    a.beat('yours');
    await a.click(`${test('drawer-close-btn')}:visible`);
    await a.read(3400);
  }
});

/**
 * Choose a field in a chart picker by opening it and clicking, not typing: the list holds only
 * two fields. The option's test id is the picker plus the field path (`primitives/form/select`).
 */
async function pickField(a: Human, pickerTestId: string, field: string): Promise<void> {
  await a.click(test(pickerTestId));
  await a.read(800);
  await a.click(test(`${pickerTestId}-option-${field}`));
  await a.read(500);
}

/**
 * The active tab of the first panel. Tab ids are made per session, and after the split there are
 * two tab strips, so `nth(0)`.
 */
async function activeQueryTabId(page: Page): Promise<string> {
  const ids = await page
    .locator(test('tab-bar'))
    .nth(0)
    .locator('[data-testid^="tab-"]')
    .evaluateAll((elements) =>
      elements
        .map((element) => element.getAttribute('data-testid') ?? '')
        .filter(
          (id) => id.startsWith('tab-') && !id.startsWith('tab-close-') && id !== 'tab-add-btn'
        )
    );
  const last = ids[ids.length - 1];
  if (!last) throw new Error('no tabs in the first panel');
  return last.slice('tab-'.length);
}
