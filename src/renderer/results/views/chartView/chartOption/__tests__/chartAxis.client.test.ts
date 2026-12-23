import {
  categoryAxisText,
  categoryLabelLayout,
  hbarLabelWidth,
  sharedPrefixCut,
  shortDateLabels,
  valueAxisName,
  withoutSharedPrefix
} from '@renderer/results/views/chartView/chartOption/chartAxis';
import { describe, expect, it } from 'vitest';

const shortOf = (labels: string[], interval: Parameters<typeof shortDateLabels>[1]) => {
  const short = shortDateLabels(labels, interval);
  return labels.map((label) => short.get(label) ?? label);
};

describe('shortDateLabels', () => {
  it('names a day by its date and month, and the year where it starts or changes', () => {
    expect(shortOf(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'], 'day')).toEqual([
      '30 Dec 2026',
      '31 Dec',
      '1 Jan 2027',
      '2 Jan'
    ]);
  });

  it('names an hour by its time, and the day where the day changes', () => {
    expect(
      shortOf(
        ['2026-08-01 22:00', '2026-08-01 23:00', '2026-08-02 00:00', '2026-08-02 01:00'],
        'hour'
      )
    ).toEqual(['1 Aug 22:00', '23:00', '2 Aug', '01:00']);
    // A day that starts after midnight, because the buckets were not filled, keeps its hour.
    expect(shortOf(['2026-08-01 22:00', '2026-08-03 05:00'], 'hour')).toEqual([
      '1 Aug 22:00',
      '3 Aug 05:00'
    ]);
    expect(shortOf(['2026-12-31 23:00', '2027-01-01 00:00'], 'hour')).toEqual([
      '31 Dec 23:00',
      '1 Jan 2027'
    ]);
  });

  it('names a week, a month and a quarter without the year until the year changes', () => {
    expect(shortOf(['2026-W52', '2026-W53', '2027-W01'], 'week')).toEqual([
      'W52 2026',
      'W53',
      'W01 2027'
    ]);
    expect(shortOf(['2026-11', '2026-12', '2027-01'], 'month')).toEqual([
      'Nov 2026',
      'Dec',
      'Jan 2027'
    ]);
    expect(shortOf(['2026-Q3', '2026-Q4', '2027-Q1'], 'quarter')).toEqual([
      'Q3 2026',
      'Q4',
      'Q1 2027'
    ]);
    expect(shortOf(['2025', '2026'], 'year')).toEqual(['2025', '2026']);
  });

  it('leaves out a label in another format, and the next label names its year again', () => {
    const short = shortDateLabels(['2026-08', 'Unknown', '2026-09'], 'month');
    expect(short.has('Unknown')).toBe(false);
    expect(short.get('2026-09')).toBe('Sep 2026');
    // A day label is not a month bucket.
    expect(shortDateLabels(['2026-08-01'], 'month').size).toBe(0);
  });
});

describe('categoryLabelLayout', () => {
  it('keeps a few short labels flat', () => {
    expect(categoryLabelLayout(['A', 'B', 'C'], 11, false).rotate).toBe(0);
    expect(categoryLabelLayout(['north', 'south', 'east', 'west'], 9, true).rotate).toBe(0);
  });

  it('tilts labels that cannot sit side by side, and cuts them shorter as the count grows', () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `Customer number ${i}`);
    const few = categoryLabelLayout(names(8), 11, false);
    const many = categoryLabelLayout(names(50), 11, false);
    expect(few.rotate).toBe(45);
    expect(many.rotate).toBe(45);
    expect(many.width).toBeLessThan(few.width);
  });

  it('tilts on a small panel what fits on a normal one', () => {
    const labels = ['Electronics', 'Clothing', 'Garden', 'Books'];
    expect(categoryLabelLayout(labels, 11, false).rotate).toBe(0);
    expect(categoryLabelLayout(labels, 9, true).rotate).toBe(45);
  });
});

describe('hbarLabelWidth', () => {
  it('takes the width of the longest label, between a floor and a cap', () => {
    expect(hbarLabelWidth(['a', 'b'], 11, false)).toBe(32);
    const medium = hbarLabelWidth(['apac', 'a much longer region'], 11, false);
    expect(medium).toBeGreaterThan(32);
    expect(medium).toBeLessThan(160);
    expect(hbarLabelWidth(['x'.repeat(200)], 11, false)).toBe(160);
    expect(hbarLabelWidth(['x'.repeat(200)], 9, true)).toBe(90);
  });
});

describe('valueAxisName', () => {
  it('joins the series names once each, and cuts a long name with an ellipsis', () => {
    expect(valueAxisName(['revenue'], 24)).toBe('revenue');
    expect(valueAxisName(['revenue', 'revenue', 'units'], 24)).toBe('revenue, units');
    const long = valueAxisName(['EU - revenue', 'US - revenue', 'APAC - revenue'], 24);
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(24);
  });
});

describe('sharedPrefixCut', () => {
  const customers = Array.from(
    { length: 60 },
    (_, i) => `customer-${String(i * 7).padStart(4, '0')}`
  );

  it('drops the start that labels share, keeping its last separator', () => {
    const cut = sharedPrefixCut(customers);
    expect(withoutSharedPrefix('customer-0042', cut)).toBe('…-0042');
    expect(withoutSharedPrefix('customer-0413', cut)).toBe('…-0413');
  });

  it('drops the whole shared start when it holds no separator', () => {
    const cut = sharedPrefixCut(['abcdefgh1', 'abcdefgh2']);
    expect(withoutSharedPrefix('abcdefgh1', cut)).toBe('…1');
  });

  it('keeps a shared start under six characters, one label, and a label that is the start', () => {
    expect(sharedPrefixCut(['eu-west', 'eu-east'])).toBe(0);
    expect(sharedPrefixCut(['customer-1'])).toBe(0);
    expect(sharedPrefixCut(['customer', 'customer-2'])).toBe(0);
  });

  it('draws the cut labels on the axis and keeps the full label as the axis data', () => {
    const text = categoryAxisText(
      customers,
      { color: '#999', fontSize: 11 },
      false,
      undefined,
      false
    );
    const formatter = (text.axisLabel as { formatter?: (v: string) => string }).formatter;
    expect(formatter?.('customer-0042')).toBe('…-0042');
    expect(text.tooltip).toEqual({ show: true });
    const plain = categoryAxisText(
      ['eu', 'us'],
      { color: '#999', fontSize: 11 },
      false,
      undefined,
      false
    );
    expect((plain.axisLabel as { formatter?: unknown }).formatter).toBeUndefined();
  });
});
