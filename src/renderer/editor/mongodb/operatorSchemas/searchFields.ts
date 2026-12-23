import type { OperatorField } from './types';

/**
 * The leaf documents every Atlas Search clause is built from.
 *
 * They live here rather than in `search.ts` because `searchSpanClauses.ts` needs them too, and
 * that file was split out when `search.ts` crossed the 800-line cap. Importing them back from
 * `search.ts` would make a cycle, since `search.ts` reads the span clauses.
 */

/**
 * The three score modifiers, as a body rather than a leaf.
 *
 * `score` and `fuzzy` named their options in prose — "boost, constant or function" — and offered
 * none of them, so `score: { | }` returned nothing at all. A key documented as taking a document
 * has to say which keys, or the documentation is the only place the answer exists.
 */
export const SCORE: OperatorField = {
  name: 'score',
  detail: 'document',
  documentation: 'Alter the relevance score — boost, constant or function',
  fields: [
    {
      name: 'boost',
      detail: 'document',
      documentation: 'Multiply the score — `value`, or `path` to read the multiplier from a field',
      fields: [
        { name: 'value', detail: 'number', documentation: 'A fixed multiplier, greater than zero' },
        {
          name: 'path',
          detail: 'string',
          documentation: 'Read the multiplier from this indexed numeric field instead'
        },
        {
          name: 'undefined',
          detail: 'number',
          documentation: 'The multiplier to use where `path` is missing (default 0)'
        }
      ]
    },
    {
      name: 'constant',
      detail: 'document',
      documentation: 'Replace the score with a fixed `value`',
      fields: [
        {
          name: 'value',
          detail: 'number',
          documentation: 'The score every matching document receives',
          required: true
        }
      ]
    },
    {
      name: 'function',
      detail: 'document',
      documentation: 'Compute the score from an expression of the indexed values',
      fields: [
        { name: 'score', detail: 'expression', documentation: 'The relevance score itself' },
        { name: 'path', detail: 'document', documentation: 'An indexed numeric field to read' },
        { name: 'constant', detail: 'number', documentation: 'A fixed number' },
        { name: 'add', detail: 'expression[]', documentation: 'Sum of the expressions' },
        { name: 'multiply', detail: 'expression[]', documentation: 'Product of the expressions' },
        { name: 'log', detail: 'expression', documentation: 'Base-10 logarithm' },
        { name: 'log1p', detail: 'expression', documentation: 'log(x + 1)' },
        { name: 'gauss', detail: 'document', documentation: 'A Gaussian decay over a path' }
      ]
    }
  ]
};

/**
 * A GeoJSON object, for the Search clauses that take one.
 *
 * The MQL `$geometry` operator has had these since its own schema was written; the Search clauses
 * declared `geometry` as a leaf, so the two spellings of the same object answered differently.
 */
export const GEOJSON_OBJECT: OperatorField[] = [
  {
    name: 'type',
    detail: 'string',
    documentation: 'The GeoJSON object type — Point, Polygon, and so on.',
    required: true
  },
  {
    name: 'coordinates',
    detail: 'array',
    documentation: 'The coordinates, nested to the depth the type requires.',
    required: true
  }
];

/**
 * The indexed field to search — a plain field NAME, not a `$`-prefixed reference.
 *
 * The object form has three documented keys and had none, so `path: { | }` fell through to the
 * 167-entry expression family. `wildcard` is accepted only by `phrase`, `regex`, `text` and
 * `wildcard`, and is mutually exclusive with the other two — a constraint the table states in
 * prose and this shape cannot express, so all three are offered together.
 */
export const PATH: OperatorField = {
  name: 'path',
  detail: 'string | string[] | document',
  documentation: 'The indexed field, or fields, to search',
  required: true,
  fields: [
    { name: 'value', detail: 'string', documentation: 'The name of the field to search.' },
    {
      name: 'multi',
      detail: 'string',
      documentation: 'The alternate analyzer named in the index definition’s `multi` object.'
    },
    {
      name: 'wildcard',
      detail: 'string',
      documentation:
        'A `*` pattern matching field names, including nested ones. Cannot appear beside `value` or `multi`.'
    }
  ]
};

export const QUERY: OperatorField = {
  name: 'query',
  detail: 'string | string[]',
  documentation: 'The term or terms to search for',
  required: true
};

export const FUZZY: OperatorField = {
  name: 'fuzzy',
  detail: 'document',
  documentation: 'Tolerate typos — maxEdits, prefixLength, maxExpansions',
  fields: [
    {
      name: 'maxEdits',
      detail: 'int',
      documentation: 'How many single-character edits a match may need — 1 (default) or 2'
    },
    {
      name: 'prefixLength',
      detail: 'int',
      documentation: 'Leading characters that must match exactly (default 0)'
    },
    {
      name: 'maxExpansions',
      detail: 'int',
      documentation: 'How many variations of the term to search for (default 50)'
    }
  ]
};
