/**
 * The aggregation builder stage by stage, then the answer as a chart. Each stage's preview lands
 * before the next is written. The `$lookup` is filled by choosing from schema-read pickers, and
 * its preview shows the joined customer inside the order.
 */
import type { Page } from 'playwright';
import { connectTo, DEMO_DATABASES, DEMO_URI, listCollections, listDatabases } from '../arrange';
import type { Human } from '../human';
import { defineScene, encodeTreeId, test } from '../scene';

const DB = 'ecommerce';
const COLLECTION = 'orders';

/**
 * The builder's splitter in this tab. `react-resizable-panels`' `Separator` drops unknown props,
 * so no test id can go on it.
 */
const SPLITTER = `${test('query-tab')} [data-separator]`;

export default defineScene({
  id: 'aggregation-chart',
  description: 'Build a pipeline stage by stage, then read the result as a chart',
  server: 'demo',
  /** Quicker than the hero: this video is about the previews, not the typing. */
  pace: { pointer: 0.8, typing: 0.8 },
  /** Inside the final chart hold. `encode.ts` warns and clamps if the take got shorter. */
  posterAtSec: 88,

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
    a.beat('open orders');
    await a.click(
      test(`tree-node-${encodeTreeId('collection', state.connectionId, DB, COLLECTION)}`),
      { double: true }
    );
    await a.waitFor(test('result-viewer'), { timeoutMs: 45_000, settle: 900 });

    // The builder opens a `find` as `$sort` and `$limit` stages, so clear to `aggregate([])` and
    // the scene's stages start at index 0.
    a.beat('start a pipeline');
    await a.click(test('query-editor'));
    await a.key('Control+a');
    await a.key('Backspace');
    await a.typeInEditor("db.collection('orders').aggregate([])");

    a.beat('switch to the builder');
    await a.click(test('query-mode-builder'));
    await a.waitFor(test('agg-builder'), { settle: 800 });

    // Pull the splitter down first, so every stage card stays on camera while typed. 120px is the
    // most that still leaves each Run to here answer its count and a row or two.
    a.beat('more room to build in');
    await a.dragBy(SPLITTER, 0, 120);
    await a.read(600);

    // Each stage: type it, Run to here, and let the answer land. Seeing what one stage did before
    // writing the next is the argument for a builder.
    a.beat('$match — only the orders that count');
    await addStage(a, page, '$match', 0);
    await a.type("{ status: 'delivered' }", { typoRate: 0 });
    await a.key('Escape');
    await runToHere(a, 0);

    // The join panel lists the collections, and the fields of both sides from their schemas.
    a.beat('$lookup — bring the customer in');
    await addStage(a, page, '$lookup', 1, { keepTemplate: true });
    await pickInJoin(a, 'from', 'customers');
    await pickInJoin(a, 'localField', 'customerId');
    await pickInJoin(a, 'foreignField', '_id');
    await a.click(test('lookup-as'));
    await a.key('Control+a');
    await a.type('customer', { medianMs: 115, typoRate: 0 });
    await a.key('Escape');
    await runToHere(a, 1);

    a.beat('$unwind — one row per customer');
    await addStage(a, page, '$unwind', 2);
    await a.type("'$customer'", { typoRate: 0 });
    await a.key('Escape');
    await runToHere(a, 2);

    // The reveal comes after `$unwind`, which makes the joined array an object. Scoped to this
    // card: an unscoped `stage-preview-doc-0` is `$match`'s, which has no customer.
    const joined = test('agg-stage-2');

    a.beat('open one of them');
    await a.click(`${joined} ${test('stage-preview-doc-0')}`);
    await a.read(1100);

    // Scrolled after the expand: the object opens near the bottom of a short preview.
    a.beat('and the whole customer came with it');
    await a.click(`${joined} ${test('stage-preview-row-customer')}`);
    await a.read(800);
    await a.scroll(joined, 130);
    await a.read(2800);

    a.beat('$group — revenue by customer tier');
    await addStage(a, page, '$group', 3);
    await a.type("{ _id: '$customer.tier', revenue: { $sum: '$total' } }", { typoRate: 0 });
    await a.key('Escape');
    await runToHere(a, 3);

    a.beat('run the whole pipeline');
    await a.click(test('query-run-btn'));
    await a.waitFor(test('result-viewer'), { settle: 1500 });

    // Drag the result open rather than fullscreen it, so the pipeline stays beside the chart. 205px
    // gives back the 120 borrowed and adds the 85 the chart needs; 190 more would collapse the
    // builder.
    a.beat('drag the result open');
    await a.dragBy(SPLITTER, 0, -205);
    await a.read(900);

    // The editor draws a first suggestion at once; the fields are picked by hand to show the
    // pickers read the result.
    a.beat('read it as a chart instead');
    await a.click(test('result-view-chart'));
    await a.waitFor(test('chart-editor'), { settle: 1400 });

    a.beat('revenue by tier');
    await pickField(a, 'chart-field-x', '_id');
    await pickField(a, 'chart-field-y-0', 'revenue');
    await a.read(700);

    a.beat('the chart');
    await a.click(test('chart-save'));
    await a.waitFor(test('chart-display'), { settle: 600 });
    await a.read(2600);
  }
});

/** Run the pipeline up to one stage. Pointing at the button hovers the card, which reveals it. */
async function runToHere(a: Human, index: number): Promise<void> {
  await a.click(test(`agg-stage-run-to-here-${index}`));
  await a.waitFor(test('result-viewer'), { settle: 1300 });
}

/**
 * Add a stage from the menu, then click into its editor and clear it. Adding does not focus the
 * body, and every stage arrives with a template body. Select-all then Backspace: typing `{` over a
 * selection can surround it instead of replacing it.
 */
async function addStage(
  a: Human,
  page: Page,
  operator: string,
  index: number,
  options: { keepTemplate?: boolean } = {}
): Promise<void> {
  await a.click(test('agg-add-stage-btn'));
  await a.waitFor(test('add-stage-menu'), { settle: 280 });
  await a.type(operator, { medianMs: 110, typoRate: 0 });
  await a.read(300);
  await a.click(`${test('add-stage-menu')} :text-is("${operator}")`);
  await a.waitFor(test(`agg-stage-${index}`), { settle: 450 });

  // `$lookup` keeps its template: the join panel parses the body, and an empty one shows no
  // pickers.
  if (options.keepTemplate) return;

  await a.click(
    page
      .locator(test(`agg-stage-${index}`))
      .locator('.monaco-editor')
      .first()
  );
  await a.key('Control+a');
  await a.key('Backspace');
  await a.read(240);
}

/**
 * Fill one field of the `$lookup` panel. They are `Select`s when a schema exists, which `arrange`
 * makes sure of; option ids come from `primitives/form/select`.
 */
async function pickInJoin(a: Human, field: string, value: string): Promise<void> {
  await a.click(test(`lookup-${field}`));
  await a.read(300);
  await a.click(test(`lookup-${field}-option-${value}`));
  await a.read(380);
}

/**
 * Choose a chart field by its picker and option ids: an option's text holds the path and a fact,
 * so it matches neither. Typing first shows the search narrowing the result's fields.
 */
async function pickField(a: Human, pickerTestId: string, field: string): Promise<void> {
  await a.click(test(pickerTestId));
  await a.read(380);
  await a.type(field, { medianMs: 115, typoRate: 0 });
  await a.read(480);
  await a.click(test(`${pickerTestId}-option-${field}`));
  await a.read(420);
}
