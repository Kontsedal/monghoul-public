/** The option keys of each aggregation pipeline stage. */
import type { OperatorField } from './types';

export const STAGE_SCHEMAS: Record<string, OperatorField[]> = {
  $group: [
    {
      name: '_id',
      detail: 'expression',
      documentation: 'The grouping key. null groups every document into one bucket',
      required: true
    }
  ],
  $lookup: [
    {
      name: 'from',
      detail: 'string',
      documentation:
        'The foreign collection, in the same database. Required unless the sub-pipeline starts with $documents, in which case it must be omitted.'
    },
    { name: 'localField', detail: 'string', documentation: 'Field on the input documents' },
    { name: 'foreignField', detail: 'string', documentation: 'Field on the foreign documents' },
    {
      name: 'let',
      detail: 'document',
      documentation: 'Variables usable in the sub-pipeline as $$name',
      // A map of variable NAMES the user chooses.
      dynamicKeys: true
    },
    {
      name: 'pipeline',
      detail: 'stage[]',
      documentation: 'Runs on the foreign collection instead of an equality match'
    },
    {
      name: 'as',
      detail: 'string',
      documentation: 'Name of the output array field',
      required: true
    }
  ],
  $unwind: [
    {
      name: 'path',
      detail: 'field path',
      documentation: 'The array field to deconstruct, written as "$field"',
      required: true
    },
    {
      name: 'includeArrayIndex',
      detail: 'string',
      documentation: 'Name of a new field holding each element index'
    },
    {
      name: 'preserveNullAndEmptyArrays',
      detail: 'boolean',
      documentation: 'Keep documents whose array is missing, null or empty'
    }
  ],
  $bucket: [
    {
      name: 'groupBy',
      detail: 'expression',
      documentation: 'The value each document is bucketed by',
      required: true
    },
    {
      name: 'boundaries',
      detail: 'array',
      documentation: 'Ascending bucket edges; the last is exclusive',
      required: true
    },
    {
      name: 'default',
      detail: 'literal',
      documentation: 'Bucket for values outside the boundaries'
    },
    {
      name: 'output',
      detail: 'document',
      documentation: 'Accumulators per bucket; omitting it yields a count',
      // A map of output field NAMES to accumulators.
      dynamicKeys: true
    }
  ],
  $bucketAuto: [
    {
      name: 'groupBy',
      detail: 'expression',
      documentation: 'The value each document is bucketed by',
      required: true
    },
    {
      name: 'buckets',
      detail: 'number',
      documentation: 'How many buckets to distribute into',
      required: true
    },
    {
      name: 'output',
      detail: 'document',
      documentation: 'Accumulators per bucket',
      dynamicKeys: true
    },
    {
      name: 'granularity',
      detail: 'string',
      documentation: 'Preferred number series for the boundaries'
    }
  ],
  $replaceRoot: [
    {
      name: 'newRoot',
      detail: 'expression',
      documentation: 'The document that replaces the current root',
      required: true
    }
  ],
  $merge: [
    {
      name: 'into',
      detail: 'string | {db, coll}',
      documentation: 'The output collection',
      required: true,
      fields: [
        {
          name: 'db',
          detail: 'string',
          documentation: 'The output database. Omit it to write into the current one.'
        },
        { name: 'coll', detail: 'string', documentation: 'The output collection', required: true }
      ]
    },
    {
      name: 'on',
      detail: 'string | string[]',
      documentation: 'Fields identifying a matching document'
    },
    {
      name: 'let',
      detail: 'document',
      documentation: 'Variables for the whenMatched pipeline',
      dynamicKeys: true
    },
    {
      name: 'whenMatched',
      detail: 'string | stage[]',
      documentation: 'replace, keepExisting, merge, fail, or a pipeline'
    },
    { name: 'whenNotMatched', detail: 'string', documentation: 'insert, discard or fail' }
  ],
  $out: [
    {
      name: 'db',
      detail: 'string',
      documentation: 'The output database. Omit it to write into the current one.'
    },
    {
      name: 'coll',
      detail: 'string',
      documentation: 'The output collection, which is REPLACED wholesale.',
      required: true
    },
    {
      name: 'timeseries',
      detail: 'document',
      documentation:
        'Write into a time-series collection; give timeField and optionally metaField.',
      fields: [
        {
          name: 'timeField',
          detail: 'string',
          documentation: 'The field holding each document’s date',
          required: true
        },
        {
          name: 'metaField',
          detail: 'string',
          documentation: 'The field holding the metadata that identifies a series'
        },
        {
          name: 'granularity',
          detail: 'string',
          documentation: 'seconds, minutes or hours — the expected spacing between measurements'
        },
        {
          name: 'bucketMaxSpanSeconds',
          detail: 'int',
          documentation: 'Upper bound on a bucket’s time span, instead of granularity'
        },
        {
          name: 'bucketRoundingSeconds',
          detail: 'int',
          documentation: 'Rounding applied to a bucket’s start; must equal bucketMaxSpanSeconds'
        }
      ]
    }
  ],
  $unionWith: [
    {
      name: 'coll',
      detail: 'string',
      documentation:
        'The collection to union with. Required unless the pipeline starts with $documents, in which case it must be omitted.'
    },
    {
      name: 'pipeline',
      detail: 'stage[]',
      documentation: 'Runs on that collection before the union'
    }
  ],
  $graphLookup: [
    {
      name: 'from',
      detail: 'string',
      documentation: 'The collection to search recursively',
      required: true
    },
    {
      name: 'startWith',
      detail: 'expression',
      documentation: 'Value the first search starts from',
      required: true
    },
    {
      name: 'connectFromField',
      detail: 'string',
      documentation: 'Field whose value the next round searches with',
      required: true
    },
    {
      name: 'connectToField',
      detail: 'string',
      documentation: 'Field the search matches against',
      required: true
    },
    {
      name: 'as',
      detail: 'string',
      documentation: 'Name of the output array field',
      required: true
    },
    { name: 'maxDepth', detail: 'number', documentation: 'Recursion limit, counted from zero' },
    {
      name: 'depthField',
      detail: 'string',
      documentation: 'Name of a field holding each result depth'
    },
    {
      name: 'restrictSearchWithMatch',
      detail: 'document',
      documentation: 'Extra filter applied at every level'
    }
  ],
  $sample: [
    {
      name: 'size',
      detail: 'number',
      documentation: 'How many documents to select at random',
      required: true
    }
  ],
  $setWindowFields: [
    {
      name: 'partitionBy',
      detail: 'expression',
      documentation: 'Splits documents into independent windows'
    },
    {
      name: 'sortBy',
      detail: 'document',
      documentation: 'Order within each partition; required by rank and gap operators',
      // A map of field NAMES to directions.
      dynamicKeys: true
    },
    {
      name: 'output',
      detail: 'document',
      documentation: 'Field to window-operator mapping',
      required: true,
      dynamicKeys: true,
      // Each output field is `{ <windowOperator>: …, window: { … } }`. Only `window` has a shape
      // this table can describe; the operator beside it is resolved from its own schema.
      fields: [
        {
          name: 'window',
          detail: 'document',
          documentation: 'Bounds the operator to a subset of the partition',
          fields: [
            {
              name: 'documents',
              detail: '[lower, upper]',
              documentation: 'A positional window — "unbounded", "current" or an integer offset'
            },
            {
              name: 'range',
              detail: '[lower, upper]',
              documentation: 'A value window over the sortBy field, in its own units'
            },
            {
              name: 'unit',
              detail: 'string',
              documentation: 'Reads a `range` window in date units instead of raw values'
            }
          ]
        }
      ]
    }
  ],
  $densify: [
    {
      name: 'field',
      detail: 'string',
      documentation: 'The numeric or date field to fill gaps in',
      required: true
    },
    {
      name: 'partitionByFields',
      detail: 'string[]',
      documentation: 'Densify each partition independently'
    },
    {
      name: 'range',
      detail: 'document',
      documentation: 'step, unit and bounds for the generated values',
      required: true,
      fields: [
        {
          name: 'step',
          detail: 'number',
          documentation: 'The distance between generated values',
          required: true
        },
        {
          name: 'unit',
          detail: 'string',
          documentation: 'The date unit `step` counts, for a date field'
        },
        {
          name: 'bounds',
          detail: 'string | array',
          documentation: '"full", "partition", or an explicit [lower, upper]',
          required: true
        }
      ]
    }
  ],
  $fill: [
    {
      name: 'partitionBy',
      detail: 'expression',
      documentation: 'Splits documents into independent groups'
    },
    {
      name: 'partitionByFields',
      detail: 'string[]',
      documentation: 'Alternative to partitionBy, by field name'
    },
    {
      name: 'sortBy',
      detail: 'document',
      documentation: 'Required by the linear and locf methods',
      // A map of field NAMES to directions, exactly as `$setWindowFields`'s is.
      dynamicKeys: true
    },
    {
      name: 'output',
      detail: 'document',
      documentation: 'Field to fill method or value',
      required: true,
      dynamicKeys: true,
      fields: [
        {
          name: 'value',
          detail: 'expression',
          documentation: 'Fill gaps with this value. Mutually exclusive with method.'
        },
        {
          name: 'method',
          detail: 'string',
          documentation:
            'Fill gaps by rule: "linear" interpolates, "locf" carries the last value forward. Mutually exclusive with value.'
        }
      ]
    }
  ],
  $geoNear: [
    {
      /*
       * A GeoJSON point written DIRECTLY, not the `$geometry` wrapper the four query operators
       * take — so `sameAs` points at that schema for its KEYS (`type`, `coordinates`) without
       * `$geometry` itself being valid here. The docs state the accepted forms as a closed list:
       * "you can specify the point as either a GeoJSON point or legacy coordinate pair", plus a
       * `let` variable such as `near: '$$pt'`. No aggregation expression is one of them, so the
       * position offers none.
       */
      name: 'near',
      detail: 'GeoJSON | number[]',
      documentation: 'The point to measure distance from',
      required: true,
      sameAs: '$geometry'
    },
    {
      name: 'distanceField',
      detail: 'string',
      documentation:
        'Name of the field to write each distance into. Required on a time-series collection; optional elsewhere since MongoDB 8.1.'
    },
    { name: 'spherical', detail: 'boolean', documentation: 'Use spherical geometry' },
    { name: 'maxDistance', detail: 'number', documentation: 'Upper distance bound' },
    { name: 'minDistance', detail: 'number', documentation: 'Lower distance bound' },
    { name: 'query', detail: 'document', documentation: 'Filter applied before the distance sort' },
    {
      name: 'distanceMultiplier',
      detail: 'number',
      documentation: 'Factor applied to every distance'
    },
    {
      name: 'includeLocs',
      detail: 'string',
      documentation: 'Field to write the matched location into'
    },
    { name: 'key', detail: 'string', documentation: 'Which geospatial index to use' }
  ],
  $vectorSearch: [
    {
      name: 'index',
      detail: 'string',
      documentation: 'The Atlas Vector Search index name',
      required: true
    },
    { name: 'path', detail: 'string', documentation: 'The indexed vector field', required: true },
    {
      name: 'queryVector',
      detail: 'number[]',
      documentation: 'The embedding to search with',
      required: true
    },
    {
      name: 'limit',
      detail: 'number',
      documentation: 'How many documents to return',
      required: true
    },
    {
      name: 'numCandidates',
      detail: 'number',
      documentation: 'Candidates to consider; required unless exact is true'
    },
    { name: 'filter', detail: 'document', documentation: 'Pre-filter on indexed fields' },
    {
      name: 'exact',
      detail: 'boolean',
      documentation: 'Run an exact search instead of approximate'
    }
  ],
  $collStats: [
    {
      name: 'latencyStats',
      detail: 'document',
      documentation: 'Operation latency histograms',
      // A leaf here left the body of each an expression position offering all 167 expressions,
      // in a document whose whole key set the manual states as a prototype.
      fields: [
        {
          name: 'histograms',
          detail: 'boolean',
          documentation: 'Include the latency histograms. Defaults to false.'
        }
      ]
    },
    {
      name: 'storageStats',
      detail: 'document',
      documentation: 'Size and storage figures',
      fields: [
        {
          name: 'scale',
          detail: 'int',
          documentation: 'Divisor for the size values. Defaults to 1, meaning bytes.'
        }
      ]
    },
    // Both are `{}` in the documented prototype — described, and described as taking nothing.
    {
      name: 'count',
      detail: 'document',
      documentation: 'An approximate document count. Takes no options.',
      emptyDocument: true
    },
    {
      name: 'queryExecStats',
      detail: 'document',
      documentation: 'Query execution statistics. Takes no options.',
      emptyDocument: true
    }
  ],
  $changeStream: [
    {
      name: 'allChangesForCluster',
      detail: 'boolean',
      documentation: 'Watch the whole cluster rather than one database'
    },
    {
      name: 'fullDocument',
      detail: 'string',
      documentation: 'default, updateLookup, whenAvailable or required'
    },
    {
      name: 'fullDocumentBeforeChange',
      detail: 'string',
      documentation: 'off, whenAvailable or required'
    },
    { name: 'resumeAfter', detail: 'token', documentation: 'Resume from a change token' },
    { name: 'startAfter', detail: 'token', documentation: 'Resume after an invalidate event' },
    {
      name: 'startAtOperationTime',
      detail: 'Timestamp',
      documentation: 'Start from a cluster time'
    },
    {
      name: 'showExpandedEvents',
      detail: 'boolean',
      documentation: 'Include DDL events such as createIndexes'
    }
  ],
  // The two fusion stages named their nested keys in prose and declared the documents holding
  // them as LEAVES, so `{ input: { | } }` offered nothing in the stage that needs it most: the
  // pipelines are user-named, and `pipelines` is the one key the user cannot guess.
  $rankFusion: [
    {
      name: 'input',
      detail: 'document',
      documentation: 'pipelines — a name to pipeline map, each ranked independently',
      required: true,
      fields: [
        {
          name: 'pipelines',
          detail: 'document',
          documentation: 'A name to pipeline map, each ranked independently',
          required: true
        }
      ]
    },
    {
      name: 'combination',
      detail: 'document',
      documentation: 'weights per pipeline name',
      fields: [
        {
          name: 'weights',
          detail: 'document',
          documentation: 'A pipeline name to weight map — unlisted pipelines weigh 1'
        }
      ]
    },
    { name: 'scoreDetails', detail: 'boolean', documentation: 'Include how the rank was combined' }
  ],
  $scoreFusion: [
    {
      name: 'input',
      detail: 'document',
      documentation: 'pipelines and an optional normalization',
      required: true,
      fields: [
        {
          name: 'pipelines',
          detail: 'document',
          documentation: 'A name to pipeline map, each scored independently',
          required: true
        },
        {
          name: 'normalization',
          detail: 'string',
          documentation: 'How to bring the scores onto one scale — none, sigmoid or minMaxScaler',
          required: true
        }
      ]
    },
    {
      name: 'combination',
      detail: 'document',
      documentation: 'method and weights',
      fields: [
        {
          name: 'method',
          detail: 'string',
          documentation: 'avg (default) or expression'
        },
        {
          name: 'weights',
          detail: 'document',
          documentation: 'A pipeline name to weight map — only with method "avg"'
        },
        {
          name: 'expression',
          detail: 'expression',
          documentation: 'How to combine the scores — only with method "expression"'
        }
      ]
    },
    { name: 'scoreDetails', detail: 'boolean', documentation: 'Include how the score was combined' }
  ],
  $score: [
    {
      name: 'score',
      detail: 'expression',
      documentation: 'The value to use as the new score',
      required: true
    },
    { name: 'normalization', detail: 'string', documentation: 'none, sigmoid or minMaxScaler' },
    {
      name: 'weight',
      detail: 'expression',
      documentation: 'Multiplier applied after normalization'
    },
    { name: 'scoreDetails', detail: 'boolean', documentation: 'Include how the score was computed' }
  ],
  $querySettings: [
    {
      name: 'showDebugQueryShape',
      detail: 'boolean',
      documentation: 'Return the debug query shape as well'
    }
  ],
  $listSampledQueries: [
    {
      name: 'namespace',
      detail: 'string',
      documentation: 'Limit the result to one `db.collection` namespace'
    }
  ],
  $listSearchIndexes: [
    { name: 'id', detail: 'string', documentation: 'The index id to describe' },
    { name: 'name', detail: 'string', documentation: 'The index name to describe' }
  ],
  $queryStats: [
    {
      name: 'transformIdentifiers',
      detail: 'document',
      documentation: 'Obscure the collection and field names in the returned query shapes',
      fields: [
        {
          name: 'algorithm',
          detail: 'string',
          documentation: 'The transformation to apply — "hmac-sha-256"',
          required: true
        },
        {
          name: 'hmacKey',
          detail: 'binData',
          documentation: 'The key the HMAC is computed with',
          required: true
        }
      ]
    }
  ],
  $listClusterCatalog: [
    {
      name: 'shards',
      detail: 'boolean',
      documentation: 'Include the shards holding each collection'
    },
    {
      name: 'balancingConfiguration',
      detail: 'boolean',
      documentation: 'Include balancer settings'
    }
  ],
  $listSessions: [
    { name: 'users', detail: 'document[]', documentation: 'Restrict to these user and db pairs' },
    { name: 'allUsers', detail: 'boolean', documentation: 'List sessions for every user' }
  ],
  $listLocalSessions: [
    { name: 'users', detail: 'document[]', documentation: 'Restrict to these user and db pairs' },
    { name: 'allUsers', detail: 'boolean', documentation: 'List sessions for every user' }
  ],
  $currentOp: [
    { name: 'allUsers', detail: 'boolean', documentation: 'Include operations from other users' },
    { name: 'idleConnections', detail: 'boolean', documentation: 'Include idle connections' },
    { name: 'idleCursors', detail: 'boolean', documentation: 'Include idle cursors' },
    { name: 'idleSessions', detail: 'boolean', documentation: 'Include idle sessions' },
    {
      name: 'localOps',
      detail: 'boolean',
      documentation: 'Report the operations of this node only'
    },
    {
      name: 'backtrace',
      detail: 'boolean',
      documentation: 'Include a stack trace for waiting locks'
    }
  ]
};
