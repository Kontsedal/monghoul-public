/**
 * The aggregation builder workspaces. Every fixture here is a query tab in builder mode, and
 * nothing else in the catalogue uses `builderStage`. They are re-exported from `workspaces.ts`.
 */
import { EVENTS, ORDERS } from './documents';
import { ixscan, panel, queryTab, result, workspace } from './workspace';

/**
 * What `BUILDER`'s pipeline returns from `EVENTS`, worked out from the fixture and not typed in.
 *
 * The result pane holds what the pipeline produces, not raw events. The group key is `$device`
 * and not `$country`, because every purchase in `EVENTS` is from NL, so a `$country`
 * group returns one row. A Decimal128 sum stays a Decimal128. A `$sum: 1` is an Int32, which the
 * renderer receives as a plain number.
 */
const PURCHASES_BY_DEVICE = (() => {
  const totals = new Map<string, { revenue: number; orders: number }>();
  for (const event of EVENTS) {
    if (event['name'] !== 'purchase') continue;
    const device = String(event['device']);
    const revenue = Number((event['revenue'] as { $numberDecimal: string }).$numberDecimal);
    const total = totals.get(device) ?? { revenue: 0, orders: 0 };
    totals.set(device, { revenue: total.revenue + revenue, orders: total.orders + 1 });
  }
  return [...totals]
    .sort(([, a], [, b]) => b.revenue - a.revenue)
    .map(([device, total]) => ({
      _id: device,
      revenue: { $numberDecimal: total.revenue.toFixed(2) },
      orders: total.orders
    }));
})();

/** The aggregation builder, mid-pipeline. */
export const BUILDER = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · aggregate',
      code: '',
      dbName: 'analytics',
      editorMode: 'builder',
      builderCollectionName: 'events',
      builderStages: [
        {
          id: 'stage-1',
          operator: '$match',
          /*
           * One condition, because `editorSplitSize` below was measured with this layout. Monaco
           * validates a stage body as JavaScript, where a bare object literal parses as a BLOCK;
           * `editor/monacoSetup.ts` turns that validation off.
           */
          body: "{\n  name: 'purchase'\n}",
          enabled: true,
          collapsed: false
        },
        {
          id: 'stage-2',
          operator: '$group',
          body: "{\n  _id: '$device',\n  revenue: { $sum: '$revenue' },\n  orders: { $sum: 1 }\n}",
          enabled: true,
          /*
           * COLLAPSED, for the same measured split as the `$match` above. A collapsed stage shows
           * its body as plain text on the header row, so the pipeline still reads as a real
           * four-stage aggregation.
           */
          collapsed: true
        },
        {
          id: 'stage-3',
          operator: '$sort',
          body: '{ revenue: -1 }',
          enabled: true,
          collapsed: true
        },
        {
          // Disabled: the builder greys a stage out rather than removing it, and that state is
          // only visible if one of them is off.
          id: 'stage-4',
          operator: '$limit',
          body: '10',
          enabled: false,
          collapsed: true
        }
      ],
      /*
       * 62, not the default 35, measured against the site's own capture: it holds all four stages
       * (the disabled `$limit` included), the whole Add Stage button and the result preview, at the
       * 1280x900 the site captures this story at.
       */
      editorSplitSize: 62,
      /*
       * `IXSCAN name_1_ts_-1`, not `result()`'s default `IXSCAN _id_`.
       *
       * The pipeline opens on `$match: { name: 'purchase' }`, which `_id_` cannot serve, and
       * `events` carries a real `name_1_ts_-1` in `fixtures/connections.ts`. The badge is in the
       * published crop.
       */
      result: result(PURCHASES_BY_DEVICE, {
        explainStats: {
          docsExamined: 12,
          keysExamined: 12,
          nReturned: PURCHASES_BY_DEVICE.length,
          executionTimeMs: 12,
          planSummary: 'IXSCAN',
          indexName: 'name_1_ts_-1'
        }
      })
    })
  ])
]);

/**
 * The builder on a `$lookup`, which is what the join guide is about.
 *
 * `BUILDER` is a `$match` / `$group` / `$sort` / `$limit` pipeline and has no join in it, so the
 * guide on joining two collections illustrated itself with a pipeline that joins nothing.
 *
 * `$lookup` is the one operator with a form helper of its own: `pipelineStageCard.tsx` renders
 * `LookupHelper` whenever the stage's operator is `$lookup`, expanded, with From, Local field,
 * Foreign field and As synced both ways with the body below it. That form is the thing the guide
 * tells the reader to use, so the scene has to be on a `$lookup` stage for the picture to be of it.
 */
export const LOOKUP_BUILDER = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · aggregate',
      code: '',
      dbName: 'shop',
      editorMode: 'builder',
      builderCollectionName: 'orders',
      editorSplitSize: 62,
      builderStages: [
        {
          id: 'stage-1',
          operator: '$match',
          // One key, for the reason written on BUILDER's own $match stage.
          body: ['{', "  status: 'shipped'", '}'].join(String.fromCharCode(10)),
          enabled: true,
          collapsed: true
        },
        {
          id: 'stage-2',
          operator: '$lookup',
          body: [
            '{',
            '  from: "customers",',
            '  localField: "customerId",',
            '  foreignField: "_id",',
            '  as: "customer"',
            '}'
          ].join(String.fromCharCode(10)),
          enabled: true,
          collapsed: false
        },
        {
          id: 'stage-3',
          operator: '$unwind',
          body: "'$customer'",
          enabled: true,
          collapsed: true
        }
      ],
      result: result(ORDERS.slice(0, 5), {
        collectionName: 'orders',
        explainStats: ixscan('status_1', 5)
      })
    })
  ])
]);

/** An empty builder on `events`: the first thing a new pipeline shows. */
export const BUILDER_EMPTY = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · aggregate',
      code: '',
      dbName: 'analytics',
      editorMode: 'builder',
      builderCollectionName: 'events',
      builderStages: [],
      editorSplitSize: 62
    })
  ])
]);

/**
 * The builder opened on a new collection tab, whose code is the `find()` every collection tab
 * opens with. It reads as its stages, `$sort` and `$limit`, with no notice.
 */
export const BUILDER_FROM_FIND = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events',
      code: "db.collection('events')\n  .find({})\n  .project({})\n  .sort({ _id: -1 })\n  .limit(100);",
      dbName: 'analytics',
      editorMode: 'builder',
      editorSplitSize: 62
    })
  ])
]);

/** One builder stage, collapsed unless said otherwise. */
const builderStage = (
  id: string,
  operator: string,
  body: string,
  extra: { enabled?: boolean; collapsed?: boolean } = {}
) => ({ id, operator, body, enabled: extra.enabled ?? true, collapsed: extra.collapsed ?? true });

/**
 * Fifteen stages: what the outline is for. Every row is collapsed, two are skipped, one has a
 * body that does not parse, and one a `$limit` of 0 (Wrong type), so the state slot
 * shows each of its quiet states in one frame.
 */
export const BUILDER_LONG = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · aggregate',
      code: '',
      dbName: 'analytics',
      editorMode: 'builder',
      builderCollectionName: 'events',
      editorSplitSize: 78,
      builderStages: [
        builderStage('s1', '$match', "{ name: 'purchase' }"),
        builderStage('s2', '$addFields', "{ day: { $dateTrunc: { date: '$ts', unit: 'day' } } }"),
        builderStage(
          's3',
          '$lookup',
          '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }'
        ),
        builderStage('s4', '$unwind', "'$customer'"),
        builderStage('s5', '$match', "{ 'customer.tier': 'gold' }", { enabled: false }),
        builderStage('s6', '$project', '{ day: 1, revenue: 1, country: 1 }'),
        builderStage(
          's7',
          '$group',
          "{ _id: { day: '$day', country: '$country' }, revenue: { $sum: '$revenue' } }"
        ),
        builderStage('s8', '$sort', "{ '_id.day': 1 }"),
        builderStage(
          's9',
          '$setWindowFields',
          "{ partitionBy: '$_id.country', sortBy: { '_id.day': 1 }, output: { running: { $sum: '$revenue' } } }"
        ),
        builderStage('s10', '$match', '{ running: { $gt: 1000 '),
        builderStage('s11', '$sort', '{ running: -1 }'),
        builderStage('s12', '$skip', '0', { enabled: false }),
        builderStage('s13', '$limit', '0'),
        builderStage(
          's14',
          '$project',
          "{ _id: 0, day: '$_id.day', country: '$_id.country', running: 1 }"
        ),
        builderStage('s15', '$sortByCount', "'$country'")
      ]
    })
  ])
]);

/**
 * A pipeline `$lookup`, with `let` and `pipeline`, open under its Lookup Helper, and a `$facet`
 * below it. The helper has to keep the keys it does not show, and say which ones they are.
 */
export const BUILDER_LOOKUP_PIPELINE = workspace([
  panel('panel-main', [
    queryTab({
      title: 'customers · aggregate',
      code: '',
      dbName: 'shop',
      editorMode: 'builder',
      builderCollectionName: 'customers',
      editorSplitSize: 72,
      builderStages: [
        builderStage(
          'stage-1',
          '$lookup',
          [
            '{',
            '  from: "orders",',
            "  let: { id: '$_id' },",
            "  pipeline: [{ $match: { $expr: { $eq: ['$customerId', '$$id'] } } }],",
            '  as: "orders"',
            '}'
          ].join(String.fromCharCode(10)),
          { collapsed: false }
        ),
        builderStage(
          'stage-2',
          '$facet',
          "{ byRegion: [{ $sortByCount: '$region' }], total: [{ $count: 'n' }] }"
        )
      ]
    })
  ])
]);

/**
 * `shop.orders` joined to its customers, with the fourth stage open: the scene for completions
 * that follow a pipeline.
 *
 * The first three stages are collapsed, so the only Monaco editor on the page is the `$group`
 * one, which is the editor a scene's `typeInEditor` reaches. The `$group` body is a single key,
 * because an open body with two keys draws the squiggle `BUILDER` explains above.
 */
export const BUILDER_JOINED = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · aggregate',
      code: '',
      dbName: 'shop',
      editorMode: 'builder',
      builderCollectionName: 'orders',
      editorSplitSize: 70,
      builderStages: [
        builderStage('stage-1', '$match', "{ status: 'delivered' }"),
        builderStage(
          'stage-2',
          '$lookup',
          "{ from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer' }"
        ),
        builderStage('stage-3', '$unwind', "'$customer'"),
        builderStage('stage-4', '$group', "{ _id: '' }", { collapsed: false })
      ],
      result: result(ORDERS.slice(0, 5))
    })
  ])
]);
