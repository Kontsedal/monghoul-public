/** Methods offered after `).` — the cursor chain. */
import type { MongoSnippet } from './types';

export const CURSOR_METHODS: MongoSnippet[] = [
  {
    label: '.match()',
    operator: 'match',
    kind: 'stage',
    detail: 'Adds a $match stage to the pipeline',
    documentation: 'Filters documents in the aggregation pipeline.',
    sortText: 'g01_match',
    insertText: `.match({ \${1:filter} })`
  },
  {
    label: '.sort()',
    operator: 'sort',
    kind: 'stage',
    detail: 'Adds a $sort stage to the pipeline or sorts cursor results',
    documentation: 'Sorts documents by the specified fields. 1 for ascending, -1 for descending.',
    sortText: 'g02_sort',
    insertText: `.sort({ \${1:field}: \${2:1} })`
  },
  {
    label: '.limit()',
    operator: 'limit',
    kind: 'stage',
    detail: 'Limits the number of documents returned',
    documentation: 'Limits the number of documents passed to the next stage.',
    sortText: 'g03_limit',
    insertText: `.limit(\${1:10})`
  },
  {
    label: '.skip()',
    operator: 'skip',
    kind: 'stage',
    detail: 'Skips a specified number of documents',
    documentation: 'Skips over the specified number of documents.',
    sortText: 'g04_skip',
    insertText: `.skip(\${1:0})`
  },
  {
    label: '.project()',
    operator: 'project',
    kind: 'stage',
    detail: 'Adds a $project stage or specifies projection',
    documentation: 'Projects only specified fields to the next stage.',
    sortText: 'g05_project',
    insertText: `.project({ \${1:field}: 1 })`
  },
  {
    label: '.group()',
    operator: 'group',
    kind: 'stage',
    detail: 'Adds a $group stage to the pipeline',
    documentation: 'Groups documents by a specified expression.',
    sortText: 'g06_group',
    insertText: `.group({ _id: "\\$\${1:field}", \${2:total}: {"\\$sum": 1 } })`
  },
  {
    label: '.unwind()',
    operator: 'unwind',
    kind: 'stage',
    detail: 'Adds a $unwind stage to the pipeline',
    documentation: 'Deconstructs an array field to output one document per element.',
    sortText: 'g07_unwind',
    insertText: `.unwind("\\$\${1:arrayField}")`
  },
  {
    label: '.lookup()',
    operator: 'lookup',
    kind: 'stage',
    detail: 'Adds a $lookup stage (join) to the pipeline',
    documentation: 'Performs a left outer join with another collection.',
    sortText: 'g08_lookup',
    insertText: `.lookup({
  from: "\${1:foreignCollection}",
  localField: "\${2:localField}",
  foreignField: "\${3:foreignField}",
  as: "\${4:outputField}"
})`
  },
  {
    label: '.toArray()',
    operator: 'toArray',
    kind: 'stage',
    detail: 'Converts cursor to an array',
    documentation: 'Returns all documents from the cursor as an array.',
    sortText: 'g09_toArray',
    insertText: `.toArray()`
  },
  {
    label: '.count()',
    operator: 'count',
    kind: 'stage',
    detail: 'Returns the count of documents',
    documentation: 'Returns the count of documents that would match a find query.',
    sortText: 'g10_count',
    insertText: `.count()`
  },
  {
    label: '.explain()',
    operator: 'explain',
    kind: 'stage',
    detail: 'Returns query execution information',
    documentation: 'Provides information on query execution plans.',
    sortText: 'g11_explain',
    insertText: `.explain("\${1:executionStats}")`
  },
  {
    label: '.allowDiskUse()',
    operator: 'allowDiskUse',
    kind: 'stage',
    detail: 'Enables writing to temporary files',
    documentation: 'Allows aggregation to use disk for large datasets that exceed memory limits.',
    sortText: 'g12_allowDiskUse',
    insertText: `.allowDiskUse(true)`
  },
  {
    label: '.collation()',
    operator: 'collation',
    kind: 'stage',
    detail: 'Sets collation for string comparison',
    documentation:
      'Specifies locale-specific rules for string comparison (case sensitivity, accent marks, etc.).',
    sortText: 'g13_collation',
    insertText: `.collation({ locale: "\${1:en}", strength: \${2:2} })`
  },
  {
    label: '.hint()',
    operator: 'hint',
    kind: 'stage',
    detail: 'Forces use of a specific index',
    documentation:
      'Forces MongoDB to use a specific index for the query. Pass index name or key pattern.',
    sortText: 'g14_hint',
    insertText: `.hint({ \${1:field}: 1 })`
  },
  {
    label: '.batchSize()',
    operator: 'batchSize',
    kind: 'stage',
    detail: 'Sets cursor batch size',
    documentation: 'Controls the number of documents returned in each batch from the server.',
    sortText: 'g15_batchSize',
    insertText: `.batchSize(\${1:100})`
  },
  {
    label: '.maxTimeMS()',
    operator: 'maxTimeMS',
    kind: 'stage',
    detail: 'Sets maximum execution time',
    documentation:
      'Specifies a time limit in milliseconds. The operation is aborted if it exceeds this time.',
    sortText: 'g16_maxTimeMS',
    insertText: `.maxTimeMS(\${1:5000})`
  },
  {
    label: '.forEach()',
    operator: 'forEach',
    kind: 'stage',
    detail: 'Iterates over cursor results',
    documentation: 'Iterates the cursor and applies a callback to each document.',
    sortText: 'g17_forEach',
    insertText: `.forEach(function(doc) {\n  \${1:console.log(doc)}\n})`
  },
  {
    label: '.map()',
    operator: 'map',
    kind: 'stage',
    detail: 'Maps cursor results',
    documentation: 'Returns an array of values by applying a function to each document.',
    sortText: 'g18_map',
    insertText: `.map(function(doc) {\n  return \${1:doc}\n})`
  }
];
