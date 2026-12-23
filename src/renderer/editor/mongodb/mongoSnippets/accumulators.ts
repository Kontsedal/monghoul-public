/** The accumulators available in `$group`, `$bucket`, `$bucketAuto` and `$setWindowFields`. */
import type { MongoSnippet } from './types';

export const ACCUMULATORS: MongoSnippet[] = [
  {
    label: '$sum',
    operator: '$sum',
    kind: 'accumulator',
    detail: 'Returns the sum of numeric values',
    documentation: 'Calculates and returns the sum of numeric values. $sum: 1 counts documents.',
    sortText: 'b01_sum',
    insertText: `{"\\$sum": \${1:1}}`
  },
  {
    label: '$avg',
    operator: '$avg',
    kind: 'accumulator',
    detail: 'Returns the average value of numeric fields across documents in each group',
    documentation: 'Calculates the average of numeric values across all documents in the group.',
    sortText: 'b02_avg',
    insertText: `{"\\$avg": "\\$\${1:field}"}`
  },
  {
    label: '$min',
    operator: '$min',
    kind: 'accumulator',
    detail: 'Returns the minimum value from a set of documents',
    documentation: 'Returns the minimum value from the specified field across all documents.',
    sortText: 'b03_min',
    insertText: `{"\\$min": "\\$\${1:field}"}`
  },
  {
    label: '$max',
    operator: '$max',
    kind: 'accumulator',
    detail: 'Returns the maximum value from a set of documents',
    documentation: 'Returns the maximum value from the specified field across all documents.',
    sortText: 'b04_max',
    insertText: `{"\\$max": "\\$\${1:field}"}`
  },
  {
    label: '$first',
    operator: '$first',
    kind: 'accumulator',
    detail: 'Returns a value from the first document in each group',
    documentation:
      'Returns the value from the first document in the group. Typically used after $sort.',
    sortText: 'b05_first',
    insertText: `{"\\$first": "\\$\${1:field}"}`
  },
  {
    label: '$last',
    operator: '$last',
    kind: 'accumulator',
    detail: 'Returns a value from the last document in each group',
    documentation:
      'Returns the value from the last document in the group. Typically used after $sort.',
    sortText: 'b06_last',
    insertText: `{"\\$last": "\\$\${1:field}"}`
  },
  {
    label: '$push',
    operator: '$push',
    kind: 'accumulator',
    detail: 'Returns an array of all values from all documents in the group',
    documentation:
      'Accumulates values into an array. The resulting array contains all values, including duplicates.',
    sortText: 'b07_push',
    insertText: `{"\\$push": "\\$\${1:field}"}`
  },
  {
    label: '$addToSet',
    operator: '$addToSet',
    kind: 'accumulator',
    detail: 'Returns an array of all unique values from all documents in the group',
    documentation:
      'Accumulates unique values into a set. Unlike $push, duplicate values are not included.',
    sortText: 'b08_addToSet',
    insertText: `{"\\$addToSet": "\\$\${1:field}"}`
  },
  {
    label: '$stdDevPop',
    operator: '$stdDevPop',
    kind: 'accumulator',
    detail: 'Returns the population standard deviation of numeric fields',
    documentation:
      'Calculates the population standard deviation of numeric values. For entire population datasets.',
    sortText: 'b09_stdDevPop',
    insertText: `{"\\$stdDevPop": "\\$\${1:field}"}`
  },
  {
    label: '$stdDevSamp',
    operator: '$stdDevSamp',
    kind: 'accumulator',
    detail: 'Returns the sample standard deviation of numeric fields',
    documentation:
      'Calculates the sample standard deviation of numeric values. For sample datasets.',
    sortText: 'b10_stdDevSamp',
    insertText: `{"\\$stdDevSamp": "\\$\${1:field}"}`
  },
  {
    label: '$mergeObjects',
    operator: '$mergeObjects',
    kind: 'accumulator',
    detail: 'Combines multiple documents into a single document',
    documentation: 'Combines multiple documents into a single document during grouping.',
    sortText: 'b11_mergeObjects',
    insertText: `{"\\$mergeObjects": "\\$\\$ROOT"}`
  },
  {
    label: '$top',
    operator: '$top',
    kind: 'accumulator',
    detail: 'Returns the top element within a group according to a sort order',
    documentation: 'Returns the top element based on the specified sort order.',
    sortText: 'b12_top',
    insertText: `{"\\$top": {
  sortBy: { \${1:field}: \${2:1} },
  output: "\\$\${3:field}"
}}`
  },
  {
    label: '$bottom',
    operator: '$bottom',
    kind: 'accumulator',
    detail: 'Returns the bottom element within a group according to a sort order',
    documentation: 'Returns the bottom element based on the specified sort order.',
    sortText: 'b13_bottom',
    insertText: `{"\\$bottom": {
  sortBy: { \${1:field}: \${2:1} },
  output: "\\$\${3:field}"
}}`
  },
  {
    label: '$count',
    operator: '$count',
    kind: 'accumulator',
    detail: 'Returns the count of documents in a group',
    documentation: 'Returns the number of documents in each group. Equivalent to { $sum: 1 }.',
    sortText: 'b14_count',
    insertText: `{"\\$count": {}}`
  },
  {
    label: '$accumulator',
    operator: '$accumulator',
    kind: 'accumulator',
    detail: 'Custom JavaScript accumulator',
    documentation:
      'Defines a custom accumulator using JavaScript. Use init, accumulate, merge, and optionally finalize functions.',
    sortText: 'b15_accumulator',
    insertText: `{"\\$accumulator": {
  init: "function() { return { count: 0 }; }",
  accumulate: "function(state, \${1:field}) { state.count++; return state; }",
  merge: "function(state1, state2) { return { count: state1.count + state2.count }; }",
  finalize: "function(state) { return state.count; }",
  lang: "js"
}}`
  }
];
