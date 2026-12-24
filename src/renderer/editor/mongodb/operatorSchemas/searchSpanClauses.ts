import { PATH, QUERY, SCORE } from './searchFields';
import type { OperatorField } from './types';

/**
 * The span clauses — `span` takes exactly one of them, and five of the six nest another.
 *
 * A separate pointer target from `$searchClause` because the two sets are disjoint: a `span` may
 * not hold a `text`, and a `compound.must` may not hold a `near` with `clauses`. Pointing both at
 * one list would offer each family in the other's position, which is the mistake this file's
 * `sameAs` note exists to avoid.
 */
export const SPAN_CLAUSES: OperatorField[] = [
  {
    name: 'term',
    detail: 'document',
    documentation: 'The terms a span is built from',
    fields: [PATH, QUERY]
  },
  {
    name: 'contains',
    detail: 'document',
    documentation: 'One span inside another',
    fields: [
      {
        name: 'big',
        detail: 'span clause',
        documentation: 'The enclosing span',
        required: true,
        sameAs: '$searchSpanClause'
      },
      {
        name: 'little',
        detail: 'span clause',
        documentation: 'The enclosed span',
        required: true,
        sameAs: '$searchSpanClause'
      },
      {
        name: 'spanToReturn',
        detail: 'string',
        documentation: '"inner" or "outer" — which of the two to return',
        required: true
      },
      SCORE
    ]
  },
  {
    name: 'first',
    detail: 'document',
    documentation: 'A span that must begin near the start of the field',
    fields: [
      {
        name: 'operator',
        detail: 'span clause',
        documentation: 'The span to position',
        required: true,
        sameAs: '$searchSpanClause'
      },
      {
        name: 'endPositionLte',
        detail: 'int',
        documentation: 'How far in the span may end (default 3)'
      },
      SCORE
    ]
  },
  {
    name: 'near',
    detail: 'document',
    documentation: 'Spans that must sit close together',
    fields: [
      {
        name: 'clauses',
        detail: 'span clause[]',
        documentation: 'The spans to place',
        required: true,
        sameAs: '$searchSpanClause'
      },
      { name: 'slop', detail: 'int', documentation: 'Words allowed between them (default 0)' },
      {
        name: 'inOrder',
        detail: 'boolean',
        documentation: 'Require the written order (default false)'
      },
      SCORE
    ]
  },
  {
    name: 'or',
    detail: 'document',
    documentation: 'Any one of several spans',
    fields: [
      {
        name: 'clauses',
        detail: 'span clause[]',
        documentation: 'The alternatives',
        required: true,
        sameAs: '$searchSpanClause'
      },
      SCORE
    ]
  },
  {
    name: 'subtract',
    detail: 'document',
    documentation: 'A span minus the ones that overlap another',
    fields: [
      {
        name: 'include',
        detail: 'span clause',
        documentation: 'The span to keep',
        required: true,
        sameAs: '$searchSpanClause'
      },
      {
        name: 'exclude',
        detail: 'span clause',
        documentation: 'The span to remove',
        required: true,
        sameAs: '$searchSpanClause'
      },
      SCORE
    ]
  }
];
