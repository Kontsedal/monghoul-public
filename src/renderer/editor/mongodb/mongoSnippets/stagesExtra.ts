/**
 * Stages added after the first pass: the hybrid-search family MongoDB 8.x introduced, and the
 * diagnostic stages — several of which are `db.aggregate()` stages rather than collection ones,
 * as each snippet’s documentation says.
 */
import type { MongoSnippet } from './types';

export const EXTRA_AGGREGATION_STAGES: MongoSnippet[] = [
  {
    label: '$rankFusion',
    operator: '$rankFusion',
    kind: 'stage',
    detail: 'Combines several pipelines by reciprocal rank fusion',
    documentation:
      'Hybrid search: runs each input pipeline, then ranks by combined position rather than by score. The easier of the two fusion stages to tune.',
    sortText: 'a501_rankFusion',
    insertText: `{"\\$rankFusion": {
    input: {
      pipelines: {
        \${1:vector}: [{"\\$vectorSearch": {"index": "\${2:idx}", "path": "\${3:embedding}", "queryVector": \${4:[]}, "numCandidates": 100, "limit": 20 }}],
        \${5:text}: [{"\\$search": {"index": "\${6:idx}", "text": { "query": "\${7:term}", "path": "\${8:title}" }}}, {"\\$limit": 20 }]
      }
    },
    combination: { weights: { \${9:vector}: 0.7 } }
  }
}`
  },
  {
    label: '$scoreFusion',
    operator: '$scoreFusion',
    kind: 'stage',
    detail: 'Combines several pipelines by normalized score',
    documentation:
      'Hybrid search with finer control than $rankFusion: normalizes each pipeline’s scores, then averages them by weight. Requires MongoDB 8.2+.',
    sortText: 'a502_scoreFusion',
    insertText: `{"\\$scoreFusion": {
    input: {
      pipelines: {
        \${1:vector}: [{"\\$vectorSearch": {"index": "\${2:idx}", "path": "\${3:embedding}", "queryVector": \${4:[]}, "numCandidates": 100, "limit": 20 }}]
      },
      normalization: "\${5:sigmoid}"
    },
    combination: { method: "avg", weights: { \${6:vector}: 1 } }
  }
}`
  },
  {
    label: '$score',
    operator: '$score',
    kind: 'stage',
    detail: 'Computes and attaches a score as metadata',
    documentation:
      'Sets the score metadata field from an expression, optionally normalized to 0–1. Read it back with {"$meta": "score"}.',
    sortText: 'a503_score',
    insertText: `{"\\$score": {
    score: \${1:{ "\\$multiply": ["\\$rating", 2] }},
    normalization: "\${2:sigmoid}"
  }
}`
  },
  {
    label: '$querySettings',
    operator: '$querySettings',
    kind: 'stage',
    detail: 'Lists the query settings set on this cluster',
    documentation:
      'Returns the index hints and rejection rules attached to query shapes. MongoDB 8.0+.',
    sortText: 'a504_querySettings',
    insertText: `{"\\$querySettings": { showDebugQueryShape: \${1:false} }}`
  },
  {
    label: '$queryStats',
    operator: '$queryStats',
    kind: 'stage',
    detail: 'Returns aggregated statistics per query shape',
    documentation:
      'How often each shape ran and what it cost — the shape-level counterpart of the profiler.',
    sortText: 'a505_queryStats',
    insertText: `{"\\$queryStats": {}}`
  },
  {
    label: '$planCacheStats',
    operator: '$planCacheStats',
    kind: 'stage',
    detail: 'Returns plan cache entries for the collection',
    documentation: 'Must be the first stage. Shows which plan the optimizer cached and why.',
    sortText: 'a506_planCacheStats',
    insertText: `{"\\$planCacheStats": {}}`
  },
  {
    label: '$listSearchIndexes',
    operator: '$listSearchIndexes',
    kind: 'stage',
    detail: 'Lists the Atlas Search indexes on the collection',
    documentation: 'Must be the first stage. Filter by id or name to narrow it.',
    sortText: 'a507_listSearchIndexes',
    insertText: `{"\\$listSearchIndexes": {}}`
  },
  {
    label: '$listSampledQueries',
    operator: '$listSampledQueries',
    kind: 'stage',
    detail: 'Lists queries sampled for analyzeShardKey',
    documentation: 'Must be the first stage in a db.aggregate() pipeline.',
    sortText: 'a508_listSampledQueries',
    insertText: `{"\\$listSampledQueries": {}}`
  },
  {
    label: '$listClusterCatalog',
    operator: '$listClusterCatalog',
    kind: 'stage',
    detail: 'Lists the collections in the cluster catalog',
    documentation: 'Must be the first stage in a db.aggregate() pipeline. MongoDB 8.1+.',
    sortText: 'a509_listClusterCatalog',
    insertText: `{"\\$listClusterCatalog": { shards: \${1:false} }}`
  },
  {
    label: '$listSessions',
    operator: '$listSessions',
    kind: 'stage',
    detail: 'Lists sessions in the system sessions collection',
    documentation: 'Must be the first stage, run against the config database.',
    sortText: 'a510_listSessions',
    insertText: `{"\\$listSessions": { allUsers: \${1:true} }}`
  },
  {
    label: '$listLocalSessions',
    operator: '$listLocalSessions',
    kind: 'stage',
    detail: 'Lists sessions cached on this node',
    documentation: 'Must be the first stage in a db.aggregate() pipeline.',
    sortText: 'a511_listLocalSessions',
    insertText: `{"\\$listLocalSessions": { allUsers: \${1:true} }}`
  },
  {
    label: '$currentOp',
    operator: '$currentOp',
    kind: 'stage',
    detail: 'Returns information about in-progress operations',
    documentation: 'Must be the first stage in a db.aggregate() pipeline, run against admin.',
    sortText: 'a512_currentOp',
    insertText: `{"\\$currentOp": {
    allUsers: \${1:true},
    idleConnections: \${2:false}
  }
}`
  },
  {
    label: '$shardedDataDistribution',
    operator: '$shardedDataDistribution',
    kind: 'stage',
    detail: 'Returns data distribution across shards',
    documentation: 'Must be the first stage in a db.aggregate() pipeline, run against admin.',
    sortText: 'a513_shardedDataDistribution',
    insertText: `{"\\$shardedDataDistribution": {}}`
  },
  {
    label: '$changeStreamSplitLargeEvent',
    operator: '$changeStreamSplitLargeEvent',
    kind: 'stage',
    detail: 'Splits change events over the 16 MB limit',
    documentation:
      'Must be the last stage of a change-stream pipeline. Emits fragments the client reassembles.',
    sortText: 'a514_changeStreamSplitLargeEvent',
    insertText: `{"\\$changeStreamSplitLargeEvent": {}}`
  }
];
