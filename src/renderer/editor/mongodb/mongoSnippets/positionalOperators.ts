/**
 * The positional update operators, which are part of a FIELD PATH rather than a value —
 * `"items.$.qty"`, not `{ $: ... }`. Their snippets therefore insert a key, not an object.
 */
import type { MongoSnippet } from './types';

export const POSITIONAL_OPERATORS: MongoSnippet[] = [
  {
    label: '$',
    operator: '$',
    kind: 'operator',
    detail: 'The first array element the query matched',
    documentation:
      'Update the matched element without knowing its index. The filter must name the array field.',
    sortText: 'e601_',
    insertText: `"\${1:arrayField}.\\$": \${2:value}`
  },
  {
    label: '$[]',
    operator: '$[]',
    kind: 'operator',
    detail: 'Every element of the array',
    documentation: 'Applies the update to all elements at once.',
    sortText: 'e602_[]',
    insertText: `"\${1:arrayField}.\\$[]": \${2:value}`
  },
  {
    label: '$[<identifier>]',
    // Its own operator name rather than `$[]`: the two are different update operators, and
    // sharing one filter string would make the all-elements form shadow this one.
    operator: '$[<identifier>]',
    kind: 'operator',
    detail: 'Every element matching an arrayFilters entry',
    documentation: 'Pair it with the arrayFilters option, where the identifier is defined.',
    sortText: 'e603_[<identifier>]',
    insertText: `"\${1:arrayField}.\\$[\${2:elem}]": \${3:value}`
  }
];
