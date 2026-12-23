/**
 * Aggregation Pipeline Stages
 * These are the main stages in an aggregation pipeline
 */
import type { MongoSnippet } from './types';

export const AGGREGATION_STAGES: MongoSnippet[] = [
  {
    label: '$match',
    operator: '$match',
    kind: 'stage',
    detail: 'Filters documents to pass only matching documents to the next pipeline stage',
    documentation:
      'Filters documents based on a query. The first $match should ideally appear early in the pipeline to take advantage of indexes.',
    sortText: 'a01_match',
    insertText: `{"\\$match": {
    \${1:field}: "\${2:}"
  }
}`
  },
  {
    label: '$project',
    operator: '$project',
    kind: 'stage',
    detail:
      'Passes along the documents with only the specified fields, excluding, including, or adding fields',
    documentation:
      'Reshapes each document in the stream, such as adding new fields or removing existing fields. For each input document, $project outputs one document.',
    sortText: 'a02_project',
    insertText: `{"\\$project": {
    \${1:_id}: 0,
    \${2:field}: 1,
    \${3:newField}: "\\$\${4:existingField}"
  }
}`
  },
  {
    label: '$group',
    operator: '$group',
    kind: 'stage',
    detail: 'Groups input documents by a specified expression and applies accumulator expressions',
    documentation:
      'Separates documents into groups according to a "group key". The output is one document per unique group key. You can group by any expression.',
    sortText: 'a03_group',
    insertText: `{"\\$group": {
    _id: \${1:"\\$field"},
    \${2:count}: {"\\$sum": 1 },
    \${3:average}: {"\\$avg": "\\$\${4:numericField}" }
  }
}`
  },
  {
    label: '$lookup',
    operator: '$lookup',
    kind: 'stage',
    detail: 'Performs a left outer join to another collection in the same database',
    documentation:
      '$lookup performs an equality match on a field from the input documents with a field from the documents in the joined collection. It outputs new array field that contains the matching documents from the joined collection.',
    sortText: 'a04_lookup',
    insertText: `{"\\$lookup": {
    from: "\${1:foreignCollection}",
    localField: "\${2:localField}",
    foreignField: "\${3:foreignField}",
    as: "\${4:outputArrayField}"
  }
}`
  },
  {
    label: '$lookup (pipeline)',
    operator: '$lookup',
    kind: 'stage',
    detail: 'Performs a join using a sub-pipeline for more complex join conditions',
    documentation:
      'Advanced $lookup with a sub-pipeline for complex join logic. Useful for conditional joins and multi-stage transformations on foreign collection.',
    sortText: 'a04b_lookup_pipeline',
    insertText: `{"\\$lookup": {
    from: "\${1:foreignCollection}",
    let: { \${2:localVar}: "\\$\${3:localField}" },
    pipeline: [
      {"\\$match": {"\\$expr": {"\\$eq": ["\\$\${4:foreignField}", "\\$\\$\${5:localVar}"]
          }
        }
      }
    ],
    as: "\${6:outputArrayField}"
  }
}`
  },
  {
    label: '$unwind',
    operator: '$unwind',
    kind: 'stage',
    detail:
      'Deconstructs an array field from input documents to output a document for each array element',
    documentation:
      'Outputs a document for each element of an array field. Useful for breaking down arrays into individual documents for further processing.',
    sortText: 'a05_unwind',
    insertText: `{"\\$unwind": {
    path: "\\$\${1:arrayField}",
    preserveNullAndEmptyArrays: \${2:false}
  }
}`
  },
  {
    label: '$sort',
    operator: '$sort',
    kind: 'stage',
    detail: 'Sorts all input documents and outputs them to the next stage in sorted order',
    documentation: 'Sorts documents by the specified fields. 1 for ascending, -1 for descending.',
    sortText: 'a06_sort',
    insertText: `{"\\$sort": {
    \${1:field}: 1,
    \${2:anotherField}: -1
  }
}`
  },
  {
    label: '$skip',
    operator: '$skip',
    kind: 'stage',
    detail: 'Skips a specified number of documents and passes the remaining documents forward',
    documentation: 'Used for pagination. Skips the first N documents.',
    sortText: 'a07_skip',
    insertText: `{"\\$skip": \${1:10}
}`
  },
  {
    label: '$limit',
    operator: '$limit',
    kind: 'stage',
    detail: 'Limits the number of documents passed to the next stage in the pipeline',
    documentation: 'Used for pagination. Limits output to N documents.',
    sortText: 'a08_limit',
    insertText: `{"\\$limit": \${1:10}
}`
  },
  {
    label: '$facet',
    operator: '$facet',
    kind: 'stage',
    detail:
      'Processes multiple aggregation pipelines on the same set of input documents and outputs the results for each pipeline',
    documentation:
      'Enables you to run multiple sub-pipelines within a single stage on the same documents. Useful for faceted search, aggregating multiple dimensions simultaneously.',
    sortText: 'a09_facet',
    insertText: `{"\\$facet": {
    "\${1:categoryFacet}": [
      {"\\$match": { \${2:field}: "\${3:}" } },
      {"\\$group": { _id: "\${4:groupField}", count: {"\\$sum": 1 } } }
    ],
    "\${5:anotherFacet}": [
      {"\\$match": { \${6:field2}: "\${7:}" } }
    ]
  }
}`
  },
  {
    label: '$bucket',
    operator: '$bucket',
    kind: 'stage',
    detail:
      'Categorizes input documents based on a specified expression and boundaries into buckets and outputs a document for each bucket',
    documentation:
      'Groups documents into buckets based on specified boundaries. Useful for range-based categorization like price ranges, score ranges, etc.',
    sortText: 'a10_bucket',
    insertText: `{"\\$bucket": {
    groupBy: "\\$\${1:field}",
    boundaries: [\${2:0}, \${3:10}, \${4:20}, \${5:30}],
    default: "\${6:other}",
    output: {
      count: {"\\$sum": 1 },
      items: {"\\$push": "\\$_id" }
    }
  }
}`
  },
  {
    label: '$bucketAuto',
    operator: '$bucketAuto',
    kind: 'stage',
    detail:
      'Automatically categorizes documents into a specified number of buckets based on a field value',
    documentation:
      "Automatically determines bucket boundaries to create a roughly equal number of buckets. Useful when you don't know the exact bucket boundaries.",
    sortText: 'a11_bucketAuto',
    insertText: `{"\\$bucketAuto": {
    groupBy: "\\$\${1:field}",
    buckets: \${2:5},
    output: {
      count: {"\\$sum": 1 }
    }
  }
}`
  },
  {
    label: '$addFields',
    operator: '$addFields',
    kind: 'stage',
    detail: 'Adds new fields to documents. Useful for derived fields and enrichment',
    documentation: 'Adds new computed fields to every document without removing existing ones.',
    sortText: 'a12_addFields',
    insertText: `{"\\$addFields": {
    \${1:newField}: "\\$\${2:existingField}",
    \${3:computedField}: {"\\$multiply": ["\\$\${4:field1}", "\\$\${5:field2}"] }
  }
}`
  },
  {
    label: '$set',
    operator: '$set',
    kind: 'stage',
    detail: 'Alias for $addFields. Adds or updates fields in documents',
    documentation: '$set is an alias for $addFields. Use it to add computed fields.',
    sortText: 'a13_set',
    insertText: `{"\\$set": {
    \${1:field}: "\${2:}",
    \${3:anotherField}: {"\\$toUpper": "\\$\${4:stringField}" }
  }
}`
  },
  {
    label: '$unset',
    operator: '$unset',
    kind: 'stage',
    detail: 'Removes fields from documents',
    documentation: 'Removes one or more fields from documents.',
    sortText: 'a14_unset',
    insertText: `{"\\$unset": ["\${1:field1}", "\${2:field2}"]
}`
  },
  {
    label: '$replaceRoot',
    operator: '$replaceRoot',
    kind: 'stage',
    detail: 'Replaces each document with the specified document',
    documentation:
      'Replaces the input document with the specified document. Useful for restructuring data.',
    sortText: 'a15_replaceRoot',
    insertText: `{"\\$replaceRoot": {
    newRoot: {"\\$mergeObjects": ["\\$\${1:field}", "\\$\\$ROOT"] }
  }
}`
  },
  {
    label: '$count',
    operator: '$count',
    kind: 'stage',
    detail: 'Counts the number of documents at this stage of the pipeline',
    documentation: 'Passes a document with a count field to the next stage.',
    sortText: 'a16_count',
    insertText: `{"\\$count": "\${1:totalCount}"
}`
  },
  {
    label: '$out',
    operator: '$out',
    kind: 'stage',
    detail: 'Writes documents to a collection. Must be the last stage',
    documentation:
      'Writes the documents returned from the previous stage to a new collection. Must be the final stage in the pipeline.',
    sortText: 'a17_out',
    insertText: `{"\\$out": "\${1:outputCollection}"
}`
  },
  {
    label: '$merge',
    operator: '$merge',
    kind: 'stage',
    detail: 'Writes documents to a collection with update/insert/replace capabilities',
    documentation:
      'More flexible than $out, allows updating existing documents or inserting new ones based on match criteria.',
    sortText: 'a18_merge',
    insertText: `{"\\$merge": {
    into: "\${1:targetCollection}",
    whenMatched: "\${2:replace}",
    whenNotMatched: "\${3:insert}"
  }
}`
  },
  {
    label: '$unionWith',
    operator: '$unionWith',
    kind: 'stage',
    detail: 'Performs a union of two collections by combining documents from both',
    documentation:
      'Outputs documents from both the current collection and another collection. Useful for combining multiple data sources.',
    sortText: 'a19_unionWith',
    insertText: `{"\\$unionWith": {
    coll: "\${1:otherCollection}",
    pipeline: [
      {"\\$match": { \${2:field}: "\${3:}" } }
    ]
  }
}`
  },
  {
    label: '$graphLookup',
    operator: '$graphLookup',
    kind: 'stage',
    detail: 'Performs a recursive search on a collection',
    documentation:
      'Performs a recursive search on a collection, useful for hierarchical data like organization trees, product categories, etc.',
    sortText: 'a20_graphLookup',
    insertText: `{"\\$graphLookup": {
    from: "\${1:collection}",
    startWith: "\\$\${2:_id}",
    connectFromField: "\${3:_id}",
    connectToField: "\${4:parentId}",
    as: "\${5:descendants}",
    maxDepth: \${6:2}
  }
}`
  },
  {
    label: '$redact',
    operator: '$redact',
    kind: 'stage',
    detail:
      'Restricts the contents of documents based on information stored in the documents themselves',
    documentation:
      'Controls which fields are included or excluded based on conditional logic. Useful for field-level access control.',
    sortText: 'a21_redact',
    insertText: `{"\\$redact": {"\\$cond": [
      {"\\$eq": ["\\$level", "public"] },
      "\\$\\$KEEP",
      "\\$\\$PRUNE"
    ]
  }
}`
  },
  {
    label: '$sample',
    operator: '$sample',
    kind: 'stage',
    detail: 'Randomly selects a specified number of documents from the input',
    documentation: 'Returns random documents from the pipeline input.',
    sortText: 'a22_sample',
    insertText: `{"\\$sample": {
    size: \${1:10}
  }
}`
  },
  {
    label: '$sortByCount',
    operator: '$sortByCount',
    kind: 'stage',
    detail: 'Groups by expression and sorts by count in descending order',
    documentation:
      'Equivalent to a $group + $sort by count. Groups documents by the given expression and outputs documents with _id and count fields, sorted by count descending.',
    sortText: 'a23_sortByCount',
    insertText: `{"\\$sortByCount": "\\$\${1:field}"}`
  },
  {
    label: '$replaceWith',
    operator: '$replaceWith',
    kind: 'stage',
    detail: 'Replaces each document with the specified expression',
    documentation:
      'Alias for $replaceRoot. Replaces the input document with the specified expression.',
    sortText: 'a24_replaceWith',
    insertText: `{"\\$replaceWith": "\\$\${1:field}"}`
  },
  {
    label: '$setWindowFields',
    operator: '$setWindowFields',
    kind: 'stage',
    detail: 'Performs window function calculations across a partition of documents',
    documentation:
      'Allows you to use window functions like running totals, moving averages, and rankings.',
    sortText: 'a25_setWindowFields',
    insertText: `{"\\$setWindowFields": {
    partitionBy: "\\$\${1:partitionField}",
    sortBy: { \${2:sortField}: 1 },
    output: {
      \${3:resultField}: {
        "\\$\${4:sum}": "\\$\${5:field}",
        window: { documents: ["unbounded", "current"] }
      }
    }
  }
}`
  },
  {
    label: '$densify',
    operator: '$densify',
    kind: 'stage',
    detail: 'Fills gaps in time series or numeric sequences',
    documentation:
      'Creates new documents in a sequence where certain values in a field are missing.',
    sortText: 'a26_densify',
    insertText: `{"\\$densify": {
    field: "\${1:dateField}",
    range: {
      step: \${2:1},
      unit: "\${3:day}",
      bounds: "full"
    }
  }
}`
  },
  {
    label: '$fill',
    operator: '$fill',
    kind: 'stage',
    detail: 'Populates null and missing field values',
    documentation:
      'Fills null and missing values in specified fields. Useful for time series data.',
    sortText: 'a27_fill',
    insertText: `{"\\$fill": {
    sortBy: { \${1:dateField}: 1 },
    output: {
      "\${2:field}": { method: "\${3:linear}" }
    }
  }
}`
  },
  {
    label: '$geoNear',
    operator: '$geoNear',
    kind: 'stage',
    detail: 'Returns documents sorted by proximity to a geospatial point',
    documentation:
      'Must be the first stage in a pipeline. Returns documents ordered by distance from the specified point, with a calculated distance field.',
    sortText: 'a28_geoNear',
    insertText: `{"\\$geoNear": {
    near: { type: "Point", coordinates: [\${1:-73.98}, \${2:40.76}] },
    distanceField: "\${3:distance}",
    maxDistance: \${4:5000},
    spherical: true
  }
}`
  },
  {
    label: '$search',
    operator: '$search',
    kind: 'stage',
    detail: 'Atlas full-text search with scoring and highlighting',
    documentation:
      'Performs full-text search using an Atlas Search index. Must be the first stage in the pipeline. Only available on MongoDB Atlas.',
    sortText: 'a29_search',
    insertText: `{"\\$search": {
    index: "\${1:default}",
    text: {
      query: "\${2:search term}",
      path: "\${3:fieldName}"
    }
  }
}`
  },
  {
    label: '$vectorSearch',
    operator: '$vectorSearch',
    kind: 'stage',
    detail: 'Atlas vector similarity search (KNN)',
    documentation:
      'Performs K-nearest-neighbor vector search using an Atlas Vector Search index. Must be the first stage in the pipeline. Only available on MongoDB Atlas.',
    sortText: 'a30_vectorSearch',
    insertText: `{"\\$vectorSearch": {
    index: "\${1:vector_index}",
    path: "\${2:embedding}",
    queryVector: [\${3:0.1, 0.2, 0.3}],
    numCandidates: \${4:100},
    limit: \${5:10}
  }
}`
  },
  {
    label: '$searchMeta',
    operator: '$searchMeta',
    kind: 'stage',
    detail: 'Returns Atlas Search metadata (facets, count) without documents',
    documentation:
      'Returns metadata about search results such as facet counts, without returning the actual documents. Only available on MongoDB Atlas.',
    sortText: 'a31_searchMeta',
    insertText: `{"\\$searchMeta": {
    index: "\${1:default}",
    facet: {
      operator: { text: { query: "\${2:term}", path: "\${3:field}" } },
      facets: {
        \${4:categoryFacet}: { type: "string", path: "\${5:category}" }
      }
    }
  }
}`
  },
  {
    label: '$collStats',
    operator: '$collStats',
    kind: 'stage',
    detail: 'Returns collection-level statistics',
    documentation:
      'Returns statistics about the collection including storage size, document count, index sizes, and latency stats. Must be the first stage.',
    sortText: 'a32_collStats',
    insertText: `{"\\$collStats": {
    storageStats: {},
    count: {},
    queryExecStats: {}
  }
}`
  },
  {
    label: '$indexStats',
    operator: '$indexStats',
    kind: 'stage',
    detail: 'Returns index usage statistics',
    documentation:
      'Returns statistics about the usage of each index for the collection, including how often each index has been used and when it was last used.',
    sortText: 'a33_indexStats',
    insertText: `{"\\$indexStats": {}}`
  },
  {
    label: '$documents',
    operator: '$documents',
    kind: 'stage',
    detail: 'Generate documents from expressions',
    documentation:
      'Returns literal documents from input expressions. Useful for testing pipelines with synthetic data without reading from a collection. Available in MongoDB 7.0+.',
    sortText: 'a34_documents',
    insertText: `{"\\$documents": [
    { \${1:field}: "\${2:value}" }
  ]
}`
  },
  {
    label: '$changeStream',
    operator: '$changeStream',
    kind: 'stage',
    detail: 'Opens a change stream cursor',
    documentation:
      'Returns a cursor that watches for changes to the collection. Must be the first stage. Used for event-driven architectures and real-time sync.',
    sortText: 'a35_changeStream',
    insertText: `{"\\$changeStream": {
    fullDocument: "\${1:updateLookup}"
  }
}`
  }
];
