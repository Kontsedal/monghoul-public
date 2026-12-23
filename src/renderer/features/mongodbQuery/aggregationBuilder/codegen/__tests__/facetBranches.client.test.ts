import {
  facetSummary,
  readFacetBranches
} from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/facetBranches';
import { countArrayElements } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/stageBodyScanner';
import { describe, expect, it } from 'vitest';

describe('countArrayElements', () => {
  it('counts the top-level elements, nested brackets and strings aside', () => {
    expect(countArrayElements('[]')).toBe(0);
    expect(countArrayElements('[ ]')).toBe(0);
    expect(countArrayElements('[{ $match: { a: [1, 2] } }]')).toBe(1);
    expect(countArrayElements("[{ $sortByCount: '$region' }, { $limit: 5 }]")).toBe(2);
    expect(countArrayElements("[{ $match: { note: 'a, b ] c' } }, { $count: 'n' },]")).toBe(2);
    expect(
      countArrayElements('[\n  { $sort: { n: -1 } }, // biggest first\n  { $limit: 3 }\n]')
    ).toBe(2);
  });

  it('is null for anything that is not one array literal', () => {
    expect(countArrayElements('{ a: 1 }')).toBeNull();
    expect(countArrayElements('[1, 2')).toBeNull();
    expect(countArrayElements('[1] extra')).toBeNull();
    expect(countArrayElements('pipelineVar')).toBeNull();
  });
});

describe('readFacetBranches', () => {
  it('names each branch and counts its stages', () => {
    const body =
      "{ byRegion: [{ $sortByCount: '$region' }, { $limit: 5 }], totals: [{ $count: 'n' }] }";
    expect(readFacetBranches(body)).toEqual([
      { name: 'byRegion', stageCount: 2 },
      { name: 'totals', stageCount: 1 }
    ]);
    expect(facetSummary(readFacetBranches(body)!)).toBe('byRegion 2 stages · totals 1 stage');
  });

  it('keeps a branch whose value it cannot count, by name only', () => {
    const branches = readFacetBranches('{ saved: savedPipeline, empty: [] }')!;
    expect(branches).toEqual([
      { name: 'saved', stageCount: null },
      { name: 'empty', stageCount: 0 }
    ]);
    expect(facetSummary(branches)).toBe('saved · empty 0 stages');
  });

  it('is null for a body that is not one object literal', () => {
    expect(readFacetBranches('{ byRegion: [')).toBeNull();
    expect(readFacetBranches('')).toBeNull();
  });
});
