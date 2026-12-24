/**
 * `createTestController` + a plain (empty) `deps`: the ChartView subtree touches no deps and no
 * tRPC. The prop sync is driven by `setChartConfig`, the pushed input the bridge writes.
 *
 * ## The cases (all STRAIGHT to the controller)
 *
 *   initial state (no config / config) → `isEditing`/`localConfig` reads
 *   dataArray normalization (array / object / primitive / null) → `dataArray`
 *   fields extraction → `fields`
 *   onSave → `onSave` + `setOnConfigSave` (the pushed command)
 *   onEdit → `onEdit`
 *   onCancel (undefined / exits) → `onCancel` computed
 *   external config sync → `setChartConfig` drives the honest effect
 *   the editor child → `editor`, one member with a `chartEditor` api
 *
 * The seams: an EXTERNAL config change closes the editor mid-edit; a re-push of the same VALUE
 * does not, whether it arrives as the same object or a fresh one (the `sameChartConfig` guard over
 * the prev-`let`); onSave leaves `prevChartConfig` untouched, so a save the hub round-trips back
 * CHANGED re-fires the sync.
 *
 * Two cases here guard the draft against a query run: "does NOT close the editor when a re-run
 * re-pushes an EQUAL config as a fresh object" and "holds the SAME editor through a re-run that
 * matches nothing". The transport does not keep reference identity, so the guards compare values.
 *
 * All fixtures are module constants (the OOM identity rule).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { themeService } from '@renderer/platform/services';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import { chartViewController } from '@renderer/results/views/chartView/chartView.controller';
import { aggregateChartData } from '@renderer/results/views/chartView/helpers';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

// Module-constant fixtures (identity-stable).
const MOCK_CONFIG: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'category',
  yAxisField: 'value',
  aggregation: 'sum',
  title: 'Test Chart'
};

const MOCK_PRESET_CONFIG: ChartConfig = { ...MOCK_CONFIG, presetId: 'top-n' };

const MOCK_DATE_CONFIG: ChartConfig = {
  ...MOCK_CONFIG,
  xAxisField: 'createdAt',
  dateAggregation: { field: 'createdAt', interval: 'day' }
};

const SAMPLE_DATA = [
  { category: 'A', value: 10, count: 5 },
  { category: 'B', value: 20, count: 3 }
];

/** A `$group` output (P3 fixture 1). */
const GROUPED_ROWS = [
  { _id: 'shipped', count: 120 },
  { _id: 'pending', count: 80 },
  { _id: 'cancelled', count: 45 },
  { _id: 'returned', count: 30 },
  { _id: 'lost', count: 12 }
];

/** P3 fixture 8: 300 users with an epoch-millisecond `signupAt` over two years. */
const SIGNUP_ROWS = (() => {
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const day = 86_400_000;
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: 300 }, (_, i) => ({
    _id: { $oid: (0xdef000 + i).toString(16).padStart(24, '0') },
    email: `user${i}@example.com`,
    signupAt: start - 730 * day + Math.floor(rand() * 730 * day),
    tags: ['a', 'b'].slice(0, 1 + (i % 2)),
    plan: ['free', 'pro', 'team'][i % 3]
  }));
})();

function setup(
  props: { data?: unknown; chartConfig?: ChartConfig } = {},
  deps: Record<string, unknown> = {}
) {
  return createTestController(chartViewController, {
    deps,
    // Use `in` so an explicit `data: null`/`undefined` is preserved (not `??`-defaulted).
    props: { data: 'data' in props ? props.data : SAMPLE_DATA, chartConfig: props.chartConfig }
  });
}

describe('chartViewController', () => {
  describe('initial state', () => {
    it('starts in editing mode when no config provided', () => {
      const c = setup();
      expect(c.api.isEditing.value).toBe(true);
      expect(c.api.localConfig.value).toBeUndefined();
      c.dispose();
    });

    it('starts in display mode when config provided', () => {
      const c = setup({ chartConfig: MOCK_CONFIG });
      expect(c.api.isEditing.value).toBe(false);
      expect(c.api.localConfig.value).toEqual(MOCK_CONFIG);
      c.dispose();
    });
  });

  describe('dataArray normalization', () => {
    it('passes through arrays', () => {
      const c = setup({ data: SAMPLE_DATA });
      expect(c.api.dataArray.value).toEqual(SAMPLE_DATA);
      c.dispose();
    });

    it('wraps single object in array', () => {
      const obj = { name: 'test' };
      const c = setup({ data: obj });
      expect(c.api.dataArray.value).toEqual([obj]);
      c.dispose();
    });

    it('returns empty array for primitives', () => {
      const c = setup({ data: 'string' });
      expect(c.api.dataArray.value).toEqual([]);
      c.dispose();
    });

    it('returns empty array for null', () => {
      const c = setup({ data: null });
      expect(c.api.dataArray.value).toEqual([]);
      c.dispose();
    });
  });

  describe('fields extraction', () => {
    it("extracts field metadata from data, in the result's column order", () => {
      const c = setup({ data: SAMPLE_DATA });
      expect(c.api.fields.value.map((f) => f.path)).toEqual(['category', 'value', 'count']);
      expect(c.api.fieldKinds.value.size).toBe(0);
      c.dispose();
    });
  });

  describe('profile and suggestions (2.3.0 chart rework)', () => {
    it('reads the profile of the result, and suggests charts for it', () => {
      const c = setup({ data: GROUPED_ROWS });
      expect(c.api.profile.value.rowCount).toBe(GROUPED_ROWS.length);
      expect(c.api.profile.value.preAggregated).toBe(true);
      expect(c.api.recommendations.value[0]?.config).toEqual({
        chartType: 'bar',
        sortBy: { field: 'value', direction: 'desc' },
        xAxisField: '_id',
        yAxisFields: ['count'],
        aggregation: 'none'
      });
      expect(c.api.warnings.value).toEqual([]);
      // A suggestion is not a saved chart: nothing is saved until Save chart.
      expect(c.api.localConfig.value).toBeUndefined();
      c.dispose();
    });

    it('draws the count per month of epoch-millisecond signups', () => {
      const c = setup({ data: SIGNUP_ROWS });
      const [first] = c.api.recommendations.value;
      expect(first?.config).toEqual({
        chartType: 'line',
        xAxisField: 'signupAt',
        yAxisFields: ['signupAt'],
        aggregation: 'count',
        dateAggregation: { field: 'signupAt', interval: 'month' }
      });
      expect(c.api.warnings.value).toContainEqual({
        code: 'epoch-date',
        facts: { field: 'signupAt', unit: 'milliseconds' }
      });
      expect(c.api.fieldKinds.value.get('signupAt')).toEqual({ epochUnit: 'milliseconds' });

      const config = first!.config;
      const drawn = aggregateChartData(
        c.api.dataArray.value,
        config.xAxisField,
        config.yAxisFields!,
        config.aggregation,
        config.dateAggregation,
        undefined,
        undefined,
        undefined,
        c.api.fieldKinds.value
      );
      expect(drawn.labels.length).toBeGreaterThanOrEqual(24);
      expect(drawn.labels.every((label) => /^\d{4}-\d{2}$/.test(label))).toBe(true);
      const total = drawn.series[0]!.values.reduce<number>((sum, n) => sum + (n ?? 0), 0);
      expect(total).toBe(SIGNUP_ROWS.length);
      c.dispose();
    });
  });

  describe('onSave', () => {
    it('updates config, exits editing, and calls the pushed onConfigSave', () => {
      const onConfigSave = vi.fn();
      const c = setup();
      c.api.setOnConfigSave(onConfigSave);
      expect(c.api.isEditing.value).toBe(true);

      c.api.onSave(MOCK_CONFIG);

      expect(c.api.isEditing.value).toBe(false);
      expect(c.api.localConfig.value).toEqual(MOCK_CONFIG);
      expect(onConfigSave).toHaveBeenCalledWith(MOCK_CONFIG);
      c.dispose();
    });

    it('is a no-op on onConfigSave when none was pushed (optional prop)', () => {
      const c = setup();
      // No setOnConfigSave — `onConfigSave?.(...)` is an optional chain.
      expect(() => c.api.onSave(MOCK_CONFIG)).not.toThrow();
      expect(c.api.localConfig.value).toEqual(MOCK_CONFIG);
      c.dispose();
    });
  });

  describe('onEdit', () => {
    it('opens the editor over a saved chart, a preset one too', () => {
      const c = setup({ chartConfig: MOCK_PRESET_CONFIG });
      expect(c.api.isEditing.value).toBe(false);
      c.api.onEdit();
      expect(c.api.isEditing.value).toBe(true);
      c.dispose();
    });
  });

  describe('onCancel', () => {
    it('is undefined when no config exists', () => {
      const c = setup();
      expect(c.api.onCancel.value).toBeUndefined();
      c.dispose();
    });

    it('exits editing when config exists', () => {
      const c = setup({ chartConfig: MOCK_CONFIG });
      c.api.onEdit();
      expect(c.api.isEditing.value).toBe(true);
      c.api.onCancel.value?.();
      expect(c.api.isEditing.value).toBe(false);
      c.dispose();
    });
  });

  describe('external config sync (honest effect + prev guard)', () => {
    it('syncs localConfig and closes the editor when a new chartConfig is pushed', () => {
      const c = setup({ chartConfig: MOCK_CONFIG });
      expect(c.api.localConfig.value).toEqual(MOCK_CONFIG);

      const newConfig = { ...MOCK_CONFIG, title: 'Updated' };
      c.api.setChartConfig(newConfig);

      expect(c.api.localConfig.value).toEqual(newConfig);
      expect(c.api.isEditing.value).toBe(false);
      c.dispose();
    });

    it('closes the editor MID-EDIT on an external change (an MCP save)', () => {
      const c = setup({ chartConfig: MOCK_CONFIG });
      c.api.onEdit();
      expect(c.api.isEditing.value).toBe(true);

      // An external save arrives with a preset config while the user is editing.
      c.api.setChartConfig(MOCK_PRESET_CONFIG);
      expect(c.api.isEditing.value).toBe(false); // editor closed
      expect(c.api.localConfig.value).toEqual(MOCK_PRESET_CONFIG);
      c.dispose();
    });

    it('does NOT reset when the same chartConfig identity is re-pushed (signal dedupe)', () => {
      // The no-reset here is carried by the SIGNAL's Object.is dedupe — a same-identity `set`
      // never re-notifies the effect. The guard below is what covers the case the dedupe
      // cannot: a re-push of the same VALUE as a different object.
      const c = setup({ chartConfig: MOCK_CONFIG });
      c.api.onEdit();
      expect(c.api.isEditing.value).toBe(true);

      c.api.setChartConfig(MOCK_CONFIG); // same identity — the bridge's deduped re-push
      expect(c.api.isEditing.value).toBe(true); // editor stays open
      c.dispose();
    });

    it('does NOT close the editor when a re-run re-pushes an EQUAL config as a fresh object', () => {
      // **The regression this guard exists for.** Every query run replaces the tab record with
      // the sidecar's read-back, so `result.chartConfig` arrives as a new object carrying the
      // same value — twice, at `tab:execute-start` and at `tab:execute-complete`. Under the old
      // `cfg !== prevChartConfig` reference check both read as an external save, and pressing
      // Run while editing an existing chart closed the wizard and discarded the edits.
      const c = setup({ chartConfig: MOCK_CONFIG });
      c.api.onEdit();
      expect(c.api.isEditing.value).toBe(true);

      c.api.setData([{ category: 'A', value: 11 }]); // the new result
      c.api.setChartConfig({ ...MOCK_CONFIG }); // execute-start's read-back
      expect(c.api.isEditing.value).toBe(true);
      c.api.setChartConfig({ ...MOCK_CONFIG }); // execute-complete's
      expect(c.api.isEditing.value).toBe(true);
      expect(c.api.localConfig.value).toBe(MOCK_CONFIG); // untouched, not re-seeded
      c.dispose();
    });

    it('still closes the editor when a re-pushed config differs only in a NESTED value', () => {
      // The comparison has to be structural all the way down, or an MCP save that only moves
      // `dateAggregation.interval` reads as "no change" and the display keeps the stale chart.
      const c = setup({ chartConfig: MOCK_DATE_CONFIG });
      c.api.onEdit();

      c.api.setChartConfig({
        ...MOCK_DATE_CONFIG,
        dateAggregation: { field: 'createdAt', interval: 'week' }
      });
      expect(c.api.isEditing.value).toBe(false);
      expect(c.api.localConfig.value?.dateAggregation?.interval).toBe('week');
      c.dispose();
    });

    it('a round-tripped save re-fires the sync', () => {
      // What this does NOT pin: the round-trip pushes a FRESH identity, so the case passes
      // with or without the `cfg !== prevChartConfig` guard. What it gates is the BEHAVIOUR —
      // a save that comes back from the hub as a new object is treated as an external change
      // and re-fires the sync, because `onSave` never advances the prev ref.
      const onConfigSave = vi.fn();
      const c = setup({ chartConfig: MOCK_CONFIG });
      c.api.onEdit();
      c.api.setOnConfigSave(onConfigSave);

      // Local save — the prev ref is not updated here.
      const saved = { ...MOCK_CONFIG, title: 'Saved' };
      c.api.onSave(saved);
      expect(c.api.isEditing.value).toBe(false);

      // The hub round-trips a fresh object back; it is seen as an external change and the
      // sync re-fires. The editor stays CLOSED, because the save already closed it.
      const roundTripped = { ...saved };
      c.api.setChartConfig(roundTripped);
      expect(c.api.localConfig.value).toBe(roundTripped);
      expect(c.api.isEditing.value).toBe(false);
      c.dispose();
    });
  });
});

/**
 * The chart owns its editor: one 0-or-1 collection. The generic mechanism is in
 * `attachWhen.client.test.ts`; these cases pin the predicate and what the member is handed.
 */
describe('chartViewController — the editor child (2.3.0 chart rework)', () => {
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));
  const DEPS = { theme: themeService };
  type Draft = { draft: { value: ChartConfig }; setTitle: (t: string) => void; onSave: () => void };
  const editorOf = (c: ReturnType<typeof setup>) =>
    c.api.editor.items.value[0]?.api as Draft | undefined;

  it('holds the editor on a fresh result, with the first suggestion as its draft', async () => {
    const c = setup({ data: GROUPED_ROWS }, DEPS);
    await flush();
    expect(c.api.editor.items.value).toHaveLength(1);
    expect(editorOf(c)?.draft.value).toEqual(c.api.recommendations.value[0]?.config);
    c.dispose();
  });

  it('holds none over a saved chart until Edit, and a fresh one per Edit', async () => {
    const c = setup({ chartConfig: MOCK_CONFIG }, DEPS);
    await flush();
    expect(c.api.editor.items.value).toHaveLength(0);
    c.api.onEdit();
    await flush();
    const first = editorOf(c);
    expect(first?.draft.value).toMatchObject({ xAxisField: 'category', yAxisFields: ['value'] });
    c.api.onCancel.value?.();
    await flush();
    expect(c.api.editor.items.value).toHaveLength(0);
    c.api.onEdit();
    await flush();
    expect(editorOf(c)).not.toBe(first);
    c.dispose();
  });

  it('saves through the editor: the chart takes the config and the editor closes', async () => {
    const onConfigSave = vi.fn();
    const c = setup({ data: GROUPED_ROWS }, DEPS);
    c.api.setOnConfigSave(onConfigSave);
    await flush();
    editorOf(c)?.onSave();
    await flush();
    const saved = c.api.recommendations.value[0]?.config;
    expect(onConfigSave).toHaveBeenCalledWith(saved);
    expect(c.api.localConfig.value).toEqual(saved);
    expect(c.api.editor.items.value).toHaveLength(0);
    c.dispose();
  });

  it('holds one even when there is no data to chart — the view shows its own empty state', async () => {
    // WIDER than the view's gate, deliberately. `chartView.view.tsx` returns "No data to chart"
    // ahead of the editor, so this member is alive and unrendered; the case below is why.
    const c = setup({ data: [] }, DEPS);
    await flush();

    expect(c.api.editor.items.value).toHaveLength(1);
    c.dispose();
  });

  it('holds the SAME editor through a re-run that matches nothing, so the draft survives', async () => {
    // The draft IS the editor's signals, so a member disposed on an empty result cannot be
    // restored from anything — a query that matched no documents would silently empty it, and
    // fixing the query would not bring it back.
    const c = setup({}, DEPS);
    await flush();
    const editor = editorOf(c)!;
    editor.setTitle('Revenue by region');

    c.api.setData([]); // the re-run matched nothing
    await flush();
    expect(editorOf(c)).toBe(editor);

    c.api.setData(SAMPLE_DATA); // and the one after it matched again
    await flush();
    expect(editorOf(c)).toBe(editor);
    expect(editor.draft.value.title).toBe('Revenue by region');
    c.dispose();
  });

  /** The chart rule: the saved chart notes what it rounds. */
  describe('roundingNote', () => {
    const SUM: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'status',
      yAxisField: 'total',
      aggregation: 'sum'
    };
    const DECIMAL_ROWS = [{ status: 'a', total: { $numberDecimal: '284.90' } }];
    const TWO_FIELDS: ChartConfig = {
      ...SUM,
      yAxisField: undefined,
      yAxisFields: ['total', 'tax']
    };
    const LATER_ROW = [
      { status: 'a', total: 1, tax: 2 },
      { status: 'b', total: 3, tax: { $numberDecimal: '0.5' } }
    ];
    const SCATTER: ChartConfig = { ...SUM, chartType: 'scatter', aggregation: 'none' };
    const WIDE_X = [{ status: { $numberLong: '9007199254740993' }, total: 1 }];

    it('names a measured Decimal128, and draws a count and a safe Long', () => {
      const c = setup({ data: DECIMAL_ROWS, chartConfig: SUM });
      expect(c.api.roundingNote.value).toContain('The chart rounds "total"');
      expect(c.api.rounding.value?.fields).toEqual(['total']);
      c.api.setChartConfig({ ...SUM, aggregation: 'count' });
      expect(c.api.roundingNote.value).toBeNull();
      c.dispose();
      const safe = setup({
        data: [{ status: 'a', total: { $numberLong: '42' } }],
        chartConfig: SUM
      });
      expect(safe.api.roundingNote.value).toBeNull();
      safe.dispose();
    });

    it('reads every measured field and every row', () => {
      const c = setup({ data: LATER_ROW, chartConfig: TWO_FIELDS });
      expect(c.api.roundingNote.value).toContain('"tax"');
      c.dispose();
    });

    it('refuses a wide Long on the X axis of a scatter chart', () => {
      const c = setup({ data: WIDE_X, chartConfig: SCATTER });
      expect(c.api.roundingNote.value).toContain('"status"');
      c.dispose();
    });

    it('refuses a plain number the result marks as a rounded Long', () => {
      const data = [{ status: 'a', total: 9007199254740992 }];
      indexExactTypes(data, [{ path: [0, 'total'], type: 'long', value: '9007199254740993' }]);
      const c = setup({ data, chartConfig: SUM });
      expect(c.api.roundingNote.value).toContain('it holds 64-bit integers beyond 2^53');
      c.dispose();
    });

    it('refuses a plain integer beyond 2^53 when the result dropped its marks', () => {
      const data = [{ status: 'a', total: 2 ** 60 }];
      indexExactTypes(data, undefined, true);
      const c = setup({ data, chartConfig: SUM });
      expect(c.api.roundingNote.value).toContain('"total"');
      c.dispose();
    });

    it('notes a numeric-text measure that a double cannot hold, in words for text', () => {
      const data = [
        { status: 'a', total: '9007199254740993' },
        { status: 'b', total: '12' }
      ];
      const c = setup({ data, chartConfig: SUM });
      expect(c.api.fieldKinds.value.get('total')).toEqual({ numericText: true });
      expect(c.api.roundingNote.value).toContain(
        'it holds numbers stored as text with more than 15 digits'
      );
      c.dispose();
      const fine = setup({ data: [{ status: 'a', total: '12.50' }], chartConfig: SUM });
      expect(fine.api.roundingNote.value).toBeNull();
      fine.dispose();
    });

    it('refuses nothing while no chart is saved', () => {
      const c = setup({ data: DECIMAL_ROWS });
      expect(c.api.roundingNote.value).toBeNull();
      c.dispose();
    });
  });
});
