/**
 * Accumulators added after the first pass — the N-suffixed family, the percentile pair, and the
 * two array accumulators MongoDB 8.1 added. Kept beside `ACCUMULATORS` rather than merged into
 * it so the common ones keep sorting first.
 */
import type { MongoSnippet } from './types';

export const EXTRA_ACCUMULATORS: MongoSnippet[] = [
  {
    label: '$firstN',
    operator: '$firstN',
    kind: 'accumulator',
    detail: 'Returns the first N values in each group',
    documentation: 'Order follows the documents entering $group, so pair it with $sort.',
    sortText: 'b501_firstN',
    insertText: `{"\\$firstN": {
    input: "\\$\${1:field}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$lastN',
    operator: '$lastN',
    kind: 'accumulator',
    detail: 'Returns the last N values in each group',
    documentation: 'Order follows the documents entering $group, so pair it with $sort.',
    sortText: 'b502_lastN',
    insertText: `{"\\$lastN": {
    input: "\\$\${1:field}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$maxN',
    operator: '$maxN',
    kind: 'accumulator',
    detail: 'Returns the N largest values in each group',
    documentation: 'Ignores null and missing values.',
    sortText: 'b503_maxN',
    insertText: `{"\\$maxN": {
    input: "\\$\${1:field}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$minN',
    operator: '$minN',
    kind: 'accumulator',
    detail: 'Returns the N smallest values in each group',
    documentation: 'Ignores null and missing values.',
    sortText: 'b504_minN',
    insertText: `{"\\$minN": {
    input: "\\$\${1:field}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$topN',
    operator: '$topN',
    kind: 'accumulator',
    detail: 'Returns the top N documents by a sort order',
    documentation: 'Sorts within the group, so it needs no preceding $sort stage.',
    sortText: 'b505_topN',
    insertText: `{"\\$topN": {
    n: \${1:3},
    sortBy: { \${2:field}: \${3:-1} },
    output: "\\$\${4:field}"
  }
}`
  },
  {
    label: '$bottomN',
    operator: '$bottomN',
    kind: 'accumulator',
    detail: 'Returns the bottom N documents by a sort order',
    documentation: 'Sorts within the group, so it needs no preceding $sort stage.',
    sortText: 'b506_bottomN',
    insertText: `{"\\$bottomN": {
    n: \${1:3},
    sortBy: { \${2:field}: \${3:-1} },
    output: "\\$\${4:field}"
  }
}`
  },
  {
    label: '$median',
    operator: '$median',
    kind: 'accumulator',
    detail: 'Returns the 50th percentile of the values',
    documentation:
      'Give method "approximate"; an exact method is not available for every input size.',
    sortText: 'b507_median',
    insertText: `{"\\$median": {
    input: "\\$\${1:field}",
    method: "approximate"
  }
}`
  },
  {
    label: '$percentile',
    operator: '$percentile',
    kind: 'accumulator',
    detail: 'Returns the requested percentiles of the values',
    documentation:
      'p takes an array of fractions between 0 and 1, and the result is an array in the same order.',
    sortText: 'b508_percentile',
    insertText: `{"\\$percentile": {
    input: "\\$\${1:field}",
    p: [\${2:0.5}, \${3:0.95}],
    method: "approximate"
  }
}`
  },
  {
    label: '$concatArrays',
    operator: '$concatArrays',
    kind: 'accumulator',
    detail: 'Concatenates every array in the group',
    documentation: 'The accumulator form, added in MongoDB 8.1.',
    sortText: 'b509_concatArrays',
    insertText: `{"\\$concatArrays": "\\$\${1:arrayField}"}`
  },
  {
    label: '$setUnion',
    operator: '$setUnion',
    kind: 'accumulator',
    detail: 'Unions every array in the group into a distinct set',
    documentation: 'The accumulator form, added in MongoDB 8.1.',
    sortText: 'b510_setUnion',
    insertText: `{"\\$setUnion": "\\$\${1:arrayField}"}`
  }
];
