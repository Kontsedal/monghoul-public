/**
 * Cursor methods beyond the everyday chain — manual iteration, streaming, index bounds and the
 * flag that `noCursorTimeout()` actually is.
 */
import type { MongoSnippet } from './types';

export const EXTRA_CURSOR_METHODS: MongoSnippet[] = [
  {
    label: 'hasNext',
    operator: 'hasNext',
    kind: 'operator',
    detail: 'Whether another document is available',
    documentation: 'Awaitable. Pair with next() to walk a cursor by hand.',
    sortText: 'g501_hasNext',
    insertText: `hasNext()`
  },
  {
    label: 'next',
    operator: 'next',
    kind: 'operator',
    detail: 'Returns the next document, or null',
    documentation: 'Advances the cursor by one.',
    sortText: 'g502_next',
    insertText: `next()`
  },
  {
    label: 'tryNext',
    operator: 'tryNext',
    kind: 'operator',
    detail: 'Returns the next buffered document without waiting',
    documentation:
      'Answers null when nothing is buffered yet, rather than blocking. Useful on a tailable cursor.',
    sortText: 'g503_tryNext',
    insertText: `tryNext()`
  },
  {
    label: 'close',
    operator: 'close',
    kind: 'operator',
    detail: 'Closes the cursor on the server',
    documentation: 'Releases server resources for a cursor you stopped reading.',
    sortText: 'g504_close',
    insertText: `close()`
  },
  {
    label: 'stream',
    operator: 'stream',
    kind: 'operator',
    detail: 'Returns the cursor as an async iterable',
    documentation:
      'Lets a large result be processed document by document rather than materialized.',
    sortText: 'g505_stream',
    insertText: `stream()`
  },
  {
    label: 'clone',
    operator: 'clone',
    kind: 'operator',
    detail: 'Returns an unstarted copy of the cursor',
    documentation: 'The copy re-runs the query; the original is untouched.',
    sortText: 'g506_clone',
    insertText: `clone()`
  },
  {
    label: 'rewind',
    operator: 'rewind',
    kind: 'operator',
    detail: 'Resets the cursor to its start',
    documentation: 'Only valid before the cursor is exhausted.',
    sortText: 'g507_rewind',
    insertText: `rewind()`
  },
  {
    label: 'addCursorFlag',
    operator: 'addCursorFlag',
    kind: 'operator',
    detail: 'Sets a wire-protocol cursor flag',
    documentation: 'This is where noCursorTimeout lives — it is a flag, not a method of its own.',
    sortText: 'g508_addCursorFlag',
    insertText: `addCursorFlag("\${1:noCursorTimeout}", \${2:true})`
  },
  {
    label: 'filter',
    operator: 'filter',
    kind: 'operator',
    detail: 'Replaces the cursor’s filter',
    documentation: 'Applies before the cursor is started.',
    sortText: 'g509_filter',
    insertText: `filter({ \${1:field}: \${2:value} })`
  },
  {
    label: 'comment',
    operator: 'comment',
    kind: 'operator',
    detail: 'Attaches a comment to the operation',
    documentation: 'Shows up in the profiler and in currentOp.',
    sortText: 'g510_comment',
    insertText: `comment("\${1:why this query exists}")`
  },
  {
    label: 'min',
    operator: 'min',
    kind: 'operator',
    detail: 'Sets an inclusive lower index bound',
    documentation: 'Requires a hint naming the same index.',
    sortText: 'g511_min',
    insertText: `min({ \${1:field}: \${2:value} })`
  },
  {
    label: 'max',
    operator: 'max',
    kind: 'operator',
    detail: 'Sets an exclusive upper index bound',
    documentation: 'Requires a hint naming the same index.',
    sortText: 'g512_max',
    insertText: `max({ \${1:field}: \${2:value} })`
  },
  {
    label: 'maxAwaitTimeMS',
    operator: 'maxAwaitTimeMS',
    kind: 'operator',
    detail: 'Caps how long a tailable cursor waits for data',
    documentation: 'Only meaningful with awaitData on a tailable cursor.',
    sortText: 'g513_maxAwaitTimeMS',
    insertText: `maxAwaitTimeMS(\${1:1000})`
  },
  {
    label: 'returnKey',
    operator: 'returnKey',
    kind: 'operator',
    detail: 'Returns index keys instead of documents',
    documentation: 'A covered-query diagnostic: it shows what the index alone can answer.',
    sortText: 'g514_returnKey',
    insertText: `returnKey(\${1:true})`
  },
  {
    label: 'showRecordId',
    operator: 'showRecordId',
    kind: 'operator',
    detail: 'Adds each document’s storage record id',
    documentation: 'Appends a $recordId field to every result.',
    sortText: 'g515_showRecordId',
    insertText: `showRecordId(\${1:true})`
  }
];
