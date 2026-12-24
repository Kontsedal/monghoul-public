/** Query operators — the ones valid in a filter document and in `$match`. */
import type { MongoSnippet } from './types';

export const QUERY_OPERATORS: MongoSnippet[] = [
  {
    label: '$eq',
    operator: '$eq',
    kind: 'operator',
    detail: 'Matches values that are equal to a specified value',
    documentation: 'Specifies equality condition. Equivalent to { field: value } but explicit.',
    sortText: 'd00a_eq',
    insertText: `{"\\$eq": "\${1:}"}`
  },
  {
    label: '$ne',
    operator: '$ne',
    kind: 'operator',
    detail: 'Matches values that are not equal to a specified value',
    documentation: 'Selects documents where the field is not equal to the value.',
    sortText: 'd00b_ne',
    insertText: `{"\\$ne": "\${1:}"}`
  },
  {
    label: '$gt',
    operator: '$gt',
    kind: 'operator',
    detail: 'Matches values that are greater than a specified value',
    documentation: 'Selects documents where the field is greater than the value.',
    sortText: 'd00c_gt',
    insertText: `{"\\$gt": \${1:0}}`
  },
  {
    label: '$gte',
    operator: '$gte',
    kind: 'operator',
    detail: 'Matches values that are greater than or equal to a specified value',
    documentation: 'Selects documents where the field is greater than or equal to the value.',
    sortText: 'd00d_gte',
    insertText: `{"\\$gte": \${1:0}}`
  },
  {
    label: '$lt',
    operator: '$lt',
    kind: 'operator',
    detail: 'Matches values that are less than a specified value',
    documentation: 'Selects documents where the field is less than the value.',
    sortText: 'd00e_lt',
    insertText: `{"\\$lt": \${1:0}}`
  },
  {
    label: '$lte',
    operator: '$lte',
    kind: 'operator',
    detail: 'Matches values that are less than or equal to a specified value',
    documentation: 'Selects documents where the field is less than or equal to the value.',
    sortText: 'd00f_lte',
    insertText: `{"\\$lte": \${1:0}}`
  },
  {
    label: '$and',
    operator: '$and',
    kind: 'operator',
    detail: 'Joins query clauses with a logical AND',
    documentation:
      'Selects documents that match all the conditions. Implicit when specifying multiple fields.',
    sortText: 'd00g_and',
    insertText: `{"\\$and": [{ \${1:} }, { \${2:} }]}`
  },
  {
    label: '$or',
    operator: '$or',
    kind: 'operator',
    detail: 'Joins query clauses with a logical OR',
    documentation: 'Selects documents that match at least one of the conditions.',
    sortText: 'd00h_or',
    insertText: `{"\\$or": [{ \${1:} }, { \${2:} }]}`
  },
  {
    label: '$nor',
    operator: '$nor',
    kind: 'operator',
    detail: 'Joins query clauses with a logical NOR',
    documentation: 'Selects documents that fail all the conditions.',
    sortText: 'd00i_nor',
    insertText: `{"\\$nor": [{ \${1:} }, { \${2:} }]}`
  },
  {
    label: '$not',
    operator: '$not',
    kind: 'operator',
    detail: 'Inverts the effect of a query expression',
    documentation: 'Selects documents that do not match the query expression.',
    sortText: 'd00j_not',
    insertText: `{"\\$not": { \${1:} }}`
  },
  {
    label: '$in',
    operator: '$in',
    kind: 'operator',
    detail: 'Matches any of the values specified in an array',
    documentation:
      'Selects documents where the value of a field equals any value in the specified array.',
    sortText: 'd01_in',
    insertText: `{"\\$in": ["\${1:}", "\${2:}"]}`
  },
  {
    label: '$nin',
    operator: '$nin',
    kind: 'operator',
    detail: 'Matches none of the values specified in an array',
    documentation: 'Selects documents where the field value is not in the specified array.',
    sortText: 'd02_nin',
    insertText: `{"\\$nin": ["\${1:}", "\${2:}"]}`
  },
  {
    label: '$exists',
    operator: '$exists',
    kind: 'operator',
    detail: 'Matches documents that have the specified field',
    documentation:
      'When true, matches documents with the field. When false, matches documents without it.',
    sortText: 'd03_exists',
    insertText: `{"\\$exists": \${1:true}}`
  },
  {
    label: '$type',
    operator: '$type',
    kind: 'operator',
    detail: 'Selects documents if a field is of the specified type',
    documentation: 'Matches documents where the field is of the specified BSON type.',
    sortText: 'd04_type',
    insertText: `{"\\$type": "\${1:string}"}`
  },
  {
    label: '$regex',
    operator: '$regex',
    kind: 'operator',
    detail: 'Provides regular expression capabilities for pattern matching',
    documentation: 'Matches documents where values contain the specified pattern.',
    sortText: 'd05_regex',
    insertText: `{"\\$regex": "\${1:pattern}", "\\$options": "\${2:i}"}`
  },
  {
    label: '$text',
    operator: '$text',
    kind: 'operator',
    detail: 'Performs text search on fields with a text index',
    documentation: 'Performs a text search on the content of the fields indexed with a text index.',
    sortText: 'd06_text',
    insertText: `{"\\$text": {"\\$search": "\${1:searchTerms}" }}`
  },
  {
    label: '$mod',
    operator: '$mod',
    kind: 'operator',
    detail: 'Performs a modulo operation on a field value',
    documentation: 'Matches where field % divisor == remainder.',
    sortText: 'd07_mod',
    insertText: `{"\\$mod": [\${1:divisor}, \${2:remainder}]}`
  },
  {
    label: '$elemMatch (query)',
    operator: '$elemMatch',
    kind: 'operator',
    detail: 'Matches documents containing an array with matching elements',
    documentation:
      'Matches documents where an array field contains at least one element matching all criteria.',
    sortText: 'd08_elemMatch',
    insertText: `{"\\$elemMatch": { \${1:field}: "\${2:}" }}`
  },
  {
    label: '$all',
    operator: '$all',
    kind: 'operator',
    detail: 'Matches arrays that contain all specified elements',
    documentation: 'Selects documents where the array field contains all the specified elements.',
    sortText: 'd09_all',
    insertText: `{"\\$all": ["\${1:}", "\${2:}"]}`
  },
  {
    label: '$size (query)',
    operator: '$size',
    kind: 'operator',
    detail: 'Matches any array with specified number of elements',
    documentation:
      'Matches documents where the array field has exactly the specified number of elements.',
    sortText: 'd10_size',
    insertText: `{"\\$size": \${1:3}}`
  },
  {
    label: '$expr',
    operator: '$expr',
    kind: 'operator',
    detail: 'Allows use of aggregation expressions within query language',
    documentation: 'Allows the use of aggregation expressions within the query language.',
    sortText: 'd11_expr',
    insertText: `{"\\$expr": { "\\$\${1:gt}": ["\\$\${2:field1}", "\\$\${3:field2}"] }}`
  },
  {
    label: '$where',
    operator: '$where',
    kind: 'operator',
    detail: 'Matches documents with a JavaScript expression',
    documentation:
      'Use a JavaScript expression to match documents. Use with caution - slower than other operators.',
    sortText: 'd12_where',
    insertText: `{"\\$where": "this.\${1:field} > \${2:0}"}`
  },
  {
    label: '$geoWithin',
    operator: '$geoWithin',
    kind: 'operator',
    detail: 'Selects geometries within a bounding geometry',
    documentation:
      'Selects documents with geospatial data that exists entirely within a specified shape.',
    sortText: 'd13_geoWithin',
    insertText: `{"\\$geoWithin": {"\\$geometry": {
    type: "\${1:Polygon}",
    coordinates: [\${2:coordinates}]
  }
}}`
  },
  {
    label: '$near',
    operator: '$near',
    kind: 'operator',
    detail: 'Returns geospatial objects in proximity to a point',
    documentation:
      'Specifies a point for which a geospatial query returns the documents from nearest to farthest.',
    sortText: 'd14_near',
    insertText: `{"\\$near": {"\\$geometry": { type: "Point", coordinates: [\${1:lng}, \${2:lat}] },
  "\\$maxDistance": \${3:1000}
}}`
  }
];
