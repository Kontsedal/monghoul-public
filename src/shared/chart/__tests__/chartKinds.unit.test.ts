/** The chart kind registry: one entry per chart type, each consistent. */
import { describe, expect, it } from 'bun:test';
import { CHART_TYPE_IDS, type ChartType } from '@shared/chart/chartConfig';
import { CHART_KIND_LIST, CHART_KINDS, chartKindOf, optionApplies } from '@shared/chart/chartKinds';

describe('CHART_KINDS', () => {
  it('has one entry per chart type, under its own id, in the order of the type list', () => {
    expect(Object.keys(CHART_KINDS).sort()).toEqual([...CHART_TYPE_IDS].sort());
    for (const id of CHART_TYPE_IDS) expect(CHART_KINDS[id].id).toBe(id);
    expect(CHART_KIND_LIST.map((k) => k.id)).toEqual([...CHART_TYPE_IDS]);
  });

  it('gives every kind a label and a value range that makes sense', () => {
    const labels = CHART_KIND_LIST.map((k) => k.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const kind of CHART_KIND_LIST) {
      expect(kind.label.length).toBeGreaterThan(0);
      expect(kind.values.min).toBeLessThanOrEqual(kind.values.max);
      expect(kind.x.need === 'none').toBe(kind.x.roles.length === 0);
      expect(new Set(kind.options).size).toBe(kind.options.length);
    }
  });

  it('names the slots of the new kinds', () => {
    const pick = (id: ChartType) => CHART_KINDS[id];
    expect(pick('kpi')).toMatchObject({ label: 'Single number', values: { min: 1, max: 4 } });
    expect(pick('kpi').x.need).toBe('optional');
    expect(pick('histogram').x).toEqual({ need: 'required', roles: ['measure'] });
    expect(pick('histogram').options).toContain('bins');
    expect(pick('heatmap').yCategory).toBe(true);
    expect(pick('heatmap').options).toContain('heatmapMode');
    expect(pick('boxplot')).toMatchObject({ values: { min: 1, max: 1 }, split: false });
    expect(pick('bar').options).toEqual(expect.arrayContaining(['percent', 'seriesTypes']));
    // Only the kinds that stack offer the percent mode, and only a bar mixes in lines.
    for (const kind of CHART_KIND_LIST) {
      if (kind.options.includes('percent')) {
        expect(kind.options.includes('stacked') || kind.id.startsWith('stacked')).toBe(true);
      }
      expect(kind.options.includes('seriesTypes')).toBe(kind.id === 'bar');
    }
  });

  it('groups the type picker: six common types, the four newer kinds, two older stacked types', () => {
    const group = (g: string) => CHART_KIND_LIST.filter((k) => k.group === g).map((k) => k.id);
    expect(group('common')).toEqual(['bar', 'hbar', 'line', 'pie', 'scatter', 'area']);
    expect(group('more')).toEqual(['kpi', 'histogram', 'heatmap', 'boxplot']);
    expect(group('legacy')).toEqual(['stackedBar', 'stackedArea']);
    for (const kind of CHART_KIND_LIST) expect(kind.description.length).toBeGreaterThan(0);
  });

  it('says which kinds take a row count and which combine a bucket by an aggregation', () => {
    const rowCount = CHART_KIND_LIST.filter((k) => !k.rowCount).map((k) => k.id);
    expect(rowCount).toEqual(['scatter', 'histogram', 'boxplot']);
    const drawn = CHART_KIND_LIST.filter((k) => !k.aggregation).map((k) => k.id);
    expect(drawn).toEqual(['scatter', 'histogram', 'boxplot']);
    // A chart with no value field draws its X field's values, and takes no row count.
    for (const kind of CHART_KIND_LIST) {
      if (kind.values.max === 0) expect(kind.rowCount).toBe(false);
    }
  });

  it('answers a type this build does not know with the bar rules', () => {
    expect(chartKindOf('sankey').id).toBe('bar');
    expect(optionApplies('line', 'stacked')).toBe(true);
    expect(optionApplies('pie', 'stacked')).toBe(false);
    expect(optionApplies('histogram', 'bins')).toBe(true);
  });
});
