import { FUZZY, GEOJSON_OBJECT, PATH, QUERY, SCORE } from './searchFields';
import { SPAN_CLAUSES } from './searchSpanClauses';
import type { OperatorField } from './types';

/**
 * Atlas Search: the clause documents inside `$search` and `$searchMeta`. The stage table lists the
 * sixteen clause names; this gives each its body, so `{ $search: { text: { | } } }` and
 * `compound.must[ { | } ]` offer its keys. A table because the injected `.d.ts` is `any` there and
 * Atlas Search is not in the driver's types.
 *
 * A `compound` holds clauses that may be `compound`s, so `sameAs` points at `$searchClause` by
 * name, resolved at lookup; a self-referential object would make `operatorSchemas.client.test.ts` recurse
 * forever. `$searchClause` is never suggested.
 */

/** One entry per Atlas Search operator, in the order the reference lists them. */
const CLAUSES: OperatorField[] = [
  {
    name: 'text',
    detail: 'document',
    documentation: 'Full-text search on one or more paths',
    fields: [
      QUERY,
      PATH,
      FUZZY,
      SCORE,
      { name: 'synonyms', detail: 'string', documentation: 'A synonym mapping from the index' },
      {
        name: 'matchCriteria',
        detail: 'string',
        documentation: '"any" (default) or "all" of the terms must match'
      }
    ]
  },
  {
    name: 'phrase',
    detail: 'document',
    documentation: 'Match an ordered sequence of terms',
    fields: [
      QUERY,
      PATH,
      SCORE,
      { name: 'slop', detail: 'int', documentation: 'How many words may sit between the terms' },
      { name: 'synonyms', detail: 'string', documentation: 'A synonym mapping from the index' }
    ]
  },
  {
    name: 'autocomplete',
    detail: 'document',
    documentation: 'Prefix search for type-ahead',
    fields: [
      QUERY,
      PATH,
      FUZZY,
      SCORE,
      {
        name: 'tokenOrder',
        detail: 'string',
        documentation: '"any" (default) or "sequential"'
      }
    ]
  },
  {
    name: 'compound',
    detail: 'document',
    documentation: 'Combine clauses with must, should, mustNot and filter',
    fields: [
      {
        name: 'must',
        detail: 'clause[]',
        documentation: 'Every clause must match, and each contributes to the score',
        sameAs: '$searchClause'
      },
      {
        name: 'mustNot',
        detail: 'clause[]',
        documentation: 'No clause may match',
        sameAs: '$searchClause'
      },
      {
        name: 'should',
        detail: 'clause[]',
        documentation: 'Matching raises the score; see minimumShouldMatch',
        sameAs: '$searchClause'
      },
      {
        name: 'filter',
        detail: 'clause[]',
        documentation: 'Every clause must match, without affecting the score',
        sameAs: '$searchClause'
      },
      {
        name: 'minimumShouldMatch',
        detail: 'int',
        documentation: 'How many `should` clauses a document must satisfy'
      },
      SCORE
    ]
  },
  {
    name: 'equals',
    detail: 'document',
    documentation: 'Exact match on a boolean, number, date, ObjectId, UUID or null',
    fields: [
      PATH,
      { name: 'value', detail: 'any', documentation: 'The value to match', required: true },
      SCORE
    ]
  },
  {
    name: 'in',
    detail: 'document',
    documentation: 'Match any value in a list',
    fields: [
      PATH,
      { name: 'value', detail: 'any[]', documentation: 'The values to match', required: true },
      SCORE
    ]
  },
  {
    name: 'exists',
    detail: 'document',
    documentation: 'Documents where the path is present',
    fields: [PATH, SCORE]
  },
  {
    name: 'range',
    detail: 'document',
    documentation: 'Numeric, date or string range',
    fields: [
      PATH,
      { name: 'gt', detail: 'number | date | string', documentation: 'Greater than' },
      { name: 'gte', detail: 'number | date | string', documentation: 'Greater than or equal' },
      { name: 'lt', detail: 'number | date | string', documentation: 'Less than' },
      { name: 'lte', detail: 'number | date | string', documentation: 'Less than or equal' },
      SCORE
    ]
  },
  {
    name: 'wildcard',
    detail: 'document',
    documentation: 'Wildcard pattern match — * and ?',
    fields: [
      QUERY,
      PATH,
      SCORE,
      {
        name: 'allowAnalyzedField',
        detail: 'boolean',
        documentation: 'Run against an analyzed field anyway'
      }
    ]
  },
  {
    name: 'regex',
    detail: 'document',
    documentation: 'Regular-expression match',
    fields: [
      QUERY,
      PATH,
      SCORE,
      {
        name: 'allowAnalyzedField',
        detail: 'boolean',
        documentation: 'Run against an analyzed field anyway'
      }
    ]
  },
  {
    name: 'queryString',
    detail: 'document',
    documentation: 'Lucene-syntax query',
    fields: [
      {
        name: 'defaultPath',
        detail: 'string',
        documentation: 'The field a bare term searches',
        required: true
      },
      QUERY,
      SCORE
    ]
  },
  {
    name: 'moreLikeThis',
    detail: 'document',
    documentation: 'Documents similar to the ones given',
    fields: [
      {
        name: 'like',
        detail: 'document | document[]',
        documentation: 'One or more example documents',
        required: true
      },
      SCORE
    ]
  },
  {
    name: 'embeddedDocument',
    detail: 'document',
    documentation: 'Search inside an array of documents',
    fields: [
      PATH,
      {
        name: 'operator',
        detail: 'clause',
        documentation: 'The clause to run',
        sameAs: '$searchClause'
      },
      SCORE
    ]
  },
  {
    name: 'geoShape',
    detail: 'document',
    documentation: 'Match against a GeoJSON shape',
    fields: [
      PATH,
      {
        name: 'relation',
        detail: 'string',
        documentation: 'contains, disjoint, intersects or within',
        required: true
      },
      {
        name: 'geometry',
        detail: 'document',
        documentation: 'The GeoJSON object',
        required: true,
        // A leaf here left the brace an expression position, and its `type` inherited the
        // STAGE-owned count-type rule — so a GeoJSON `type` was offered `lowerBound` and `total`.
        fields: GEOJSON_OBJECT
      },
      SCORE
    ]
  },
  {
    name: 'geoWithin',
    detail: 'document',
    documentation: 'Match points inside a shape',
    fields: [
      PATH,
      // Its three shapes are not leaves: as leaves, every brace under one would be an expression
      // position. The page names each shape's own keys.
      {
        name: 'box',
        detail: 'document',
        documentation: 'bottomLeft and topRight points',
        fields: [
          {
            name: 'bottomLeft',
            detail: 'point',
            documentation: 'The bottom left GeoJSON point.',
            required: true,
            fields: GEOJSON_OBJECT
          },
          {
            name: 'topRight',
            detail: 'point',
            documentation: 'The top right GeoJSON point.',
            required: true,
            fields: GEOJSON_OBJECT
          }
        ]
      },
      {
        name: 'circle',
        detail: 'document',
        documentation: 'center point and radius in metres',
        fields: [
          {
            name: 'center',
            detail: 'point',
            documentation: 'The centre of the circle, as a GeoJSON point.',
            required: true,
            fields: GEOJSON_OBJECT
          },
          {
            name: 'radius',
            detail: 'number',
            documentation: 'The radius in metres. Must be zero or more.',
            required: true
          }
        ]
      },
      {
        name: 'geometry',
        detail: 'document',
        documentation: 'A GeoJSON Polygon or MultiPolygon',
        fields: GEOJSON_OBJECT
      },
      SCORE
    ]
  },
  {
    name: 'near',
    detail: 'document',
    documentation: 'Score by proximity to a number, date or point',
    fields: [
      PATH,
      {
        name: 'origin',
        detail: 'number | date | point',
        documentation: 'The pivot',
        required: true,
        // A number or a date is not a document, so the keys below are reached only when the user
        // opens a brace — and there the page allows a GeoJSON Point and nothing else.
        fields: GEOJSON_OBJECT
      },
      {
        name: 'pivot',
        detail: 'number',
        documentation: 'The distance at which the score halves',
        required: true
      },
      SCORE
    ]
  },
  {
    name: 'span',
    detail: 'document',
    documentation:
      'Positional requirements within a region of a text field — takes ONE span clause',
    sameAs: '$searchSpanClause'
  }
];

/**
 * The stage-level options, which are not clauses.
 *
 * `tracking`, the search-terms analytics option, is not here. ABSENCE from a table is weaker
 * evidence than a positive statement, and there is one: MongoDB deprecated the option with "the
 * official end-of-life and complete removal of support will occur in February 2026", and the
 * options page lists six options without it.
 */
const SEARCH_OPTIONS: OperatorField[] = [
  { name: 'index', detail: 'string', documentation: 'The Atlas Search index name' },
  {
    name: 'highlight',
    detail: 'document',
    documentation: 'Return matching snippets',
    fields: [
      {
        name: 'path',
        detail: 'string | string[]',
        documentation: 'The indexed field to highlight',
        required: true
      },
      {
        name: 'maxCharsToExamine',
        detail: 'int',
        documentation: 'How many characters of the field to look at (default 500000)'
      },
      {
        name: 'maxNumPassages',
        detail: 'int',
        documentation: 'How many snippets to return (default 5)'
      }
    ]
  },
  { name: 'concurrent', detail: 'boolean', documentation: 'Search segments in parallel' },
  {
    name: 'count',
    detail: 'document',
    documentation: 'How to count results — lowerBound or total',
    fields: [
      {
        name: 'type',
        detail: 'string',
        documentation: '"lowerBound" (default) or "total"'
      },
      {
        name: 'threshold',
        detail: 'int',
        documentation: 'Count exactly up to this many, then estimate (lowerBound only)'
      }
    ]
  },
  { name: 'searchAfter', detail: 'string', documentation: 'A paging token from a previous page' },
  { name: 'searchBefore', detail: 'string', documentation: 'A paging token, going backwards' },
  {
    name: 'sort',
    detail: 'document',
    documentation: 'Sort by indexed fields instead of score',
    // Each key is a field the USER names, and its value is `1`, `-1`, `{ $meta: "searchScore" }`
    // or the structured form below. The directions come from `literalsFor`; these are the keys of
    // the structured form, which had nowhere to come from.
    dynamicKeys: true,
    fields: [
      {
        name: 'order',
        detail: '1 | -1',
        documentation: 'Ascending or descending.',
        required: true
      },
      {
        name: 'noData',
        detail: 'string',
        documentation: '"lowest" or "highest" — where documents missing the field are placed.'
      }
    ]
  },
  {
    name: 'returnStoredSource',
    detail: 'boolean',
    documentation: 'Return only the stored fields'
  },
  {
    name: 'returnScope',
    detail: 'document',
    documentation: 'Scope the query to an embedded document field',
    fields: [
      {
        name: 'path',
        detail: 'string',
        documentation: 'The embedded document field to scope the query to.',
        required: true
      }
    ]
  },
  { name: 'scoreDetails', detail: 'boolean', documentation: 'Attach how the score was computed' }
];

/**
 * The `facet` collector, which both stages take. A facet definition takes keys, not an expression:
 * the union of the three facet types (`type` and `path` always, `numBuckets` for strings,
 * `boundaries` and `default` for numbers and dates), because the table cannot know which `type` is
 * coming.
 */
const FACET_COLLECTOR: OperatorField = {
  name: 'facet',
  detail: 'document',
  documentation: 'A collector — an operator plus a facets document',
  fields: [
    {
      name: 'operator',
      detail: 'clause',
      documentation: 'The clause to facet over. Omit to facet over every document.',
      sameAs: '$searchClause'
    },
    {
      name: 'facets',
      detail: 'document',
      documentation: 'Named string, number or date facets',
      required: true,
      dynamicKeys: true,
      fields: [
        {
          name: 'type',
          detail: 'string',
          documentation: '"string", "number" or "date".',
          required: true
        },
        {
          name: 'path',
          detail: 'string',
          documentation: 'Field path to facet on.',
          required: true
        },
        {
          name: 'numBuckets',
          detail: 'int',
          documentation: 'String facets only — how many categories to return (default 10).'
        },
        {
          name: 'boundaries',
          detail: 'array',
          documentation: 'Number and date facets — bucket boundaries, ascending.'
        },
        {
          name: 'default',
          detail: 'string',
          documentation: 'Number and date facets — a bucket for values outside the boundaries.'
        }
      ]
    }
  ]
};

/**
 * `$searchMeta`'s options are NOT `$search`'s, and the difference is a citable table.
 *
 * Its field table has exactly seven rows — `<collector-name>`, `concurrent`, `count`, `index`,
 * `<operator-name>`, `returnScope`, `returnStoredSource` — so the six options about the DOCUMENTS
 * a search returns do not apply to a stage that returns metadata. Narrowing it needs the table
 * rather than the reasonable-sounding inference, which would be WRONG: `returnStoredSource` reads
 * like a document-return option, and is in the table.
 *
 * `searchNodePreference` is the other direction — in `$search`'s table and not in this one.
 */
const SEARCH_META_OPTION_NAMES = new Set([
  'index',
  'concurrent',
  'count',
  'returnScope',
  'returnStoredSource'
]);

export const SEARCH_SCHEMAS: Record<string, OperatorField[]> = {
  /** The pointer target for every nested clause. Never suggested on its own. */
  $searchClause: CLAUSES,
  /** The same, for the span family, which nests only within itself. */
  $searchSpanClause: SPAN_CLAUSES,
  $search: [
    ...SEARCH_OPTIONS,
    {
      name: 'searchNodePreference',
      detail: 'document',
      documentation: 'Which search nodes to route the query to',
      fields: [
        {
          name: 'key',
          detail: 'string',
          documentation: 'The node preference key.',
          required: true
        }
      ]
    },
    FACET_COLLECTOR,
    ...CLAUSES
  ],
  $searchMeta: [
    ...SEARCH_OPTIONS.filter((f) => SEARCH_META_OPTION_NAMES.has(f.name)),
    FACET_COLLECTOR,
    ...CLAUSES
  ]
};
