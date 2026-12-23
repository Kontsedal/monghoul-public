/**
 * `$setOnInsert` and the array-update MODIFIERS, which are only meaningful inside a `$push` or
 * `$addToSet` and so were never offered on their own.
 */
import type { MongoSnippet } from './types';

export const EXTRA_UPDATE_OPERATORS: MongoSnippet[] = [
  {
    label: '$setOnInsert',
    operator: '$setOnInsert',
    kind: 'operator',
    detail: 'Sets fields only when an upsert inserts',
    documentation:
      'Ignored when the update matches an existing document, which is what separates it from $set.',
    sortText: 'e501_setOnInsert',
    insertText: `{"\\$setOnInsert": {
    \${1:createdAt}: \${2:new Date()}
  }
}`
  },
  {
    label: '$each',
    operator: '$each',
    kind: 'operator',
    detail: 'Applies $push or $addToSet to several values',
    documentation: 'Without it, pushing an array appends one nested array instead of its elements.',
    sortText: 'e502_each',
    insertText: `{"\\$each": [\${1:value1}, \${2:value2}]}`
  },
  {
    label: '$position',
    operator: '$position',
    kind: 'operator',
    detail: 'Chooses where $each inserts into the array',
    documentation: 'Zero-based; a negative value counts back from the end.',
    sortText: 'e503_position',
    insertText: `{"\\$position": \${1:0}}`
  },
  {
    label: '$slice',
    operator: '$slice',
    kind: 'operator',
    detail: 'Trims an array after a $push',
    documentation: 'A negative value keeps the last N elements, a positive value the first N.',
    sortText: 'e504_slice',
    insertText: `{"\\$slice": \${1:-10}}`
  },
  {
    label: '$sort',
    operator: '$sort',
    kind: 'operator',
    detail: 'Orders an array after a $push',
    documentation: 'Use 1 or -1 for scalars, or a field specification for documents.',
    sortText: 'e505_sort',
    insertText: `{"\\$sort": { \${1:field}: \${2:-1} }}`
  }
];
