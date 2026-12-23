/** Query operators outside the everyday set: JSON Schema, bitwise, spherical geo, sampling. */
import type { MongoSnippet } from './types';

export const EXTRA_QUERY_OPERATORS: MongoSnippet[] = [
  {
    label: '$jsonSchema',
    operator: '$jsonSchema',
    kind: 'operator',
    detail: 'Matches documents against a JSON Schema',
    documentation: 'The same schema language collection validators use.',
    sortText: 'd201_jsonSchema',
    insertText: `{"\\$jsonSchema": {
    bsonType: "object",
    required: ["\${1:field}"],
    properties: {
      \${2:field}: { bsonType: "\${3:string}" }
    }
  }
}`
  },
  {
    label: '$nearSphere',
    operator: '$nearSphere',
    kind: 'operator',
    detail: 'Returns documents near a point, on a sphere',
    documentation:
      'Like $near but measures on spherical geometry. Results come back sorted by distance.',
    sortText: 'd202_nearSphere',
    insertText: `{"\\$nearSphere": {
    "\\$geometry": { type: "Point", coordinates: [\${1:0}, \${2:0}] },
    "\\$maxDistance": \${3:1000}
  }
}`
  },
  {
    label: '$geoIntersects',
    operator: '$geoIntersects',
    kind: 'operator',
    detail: 'Matches geometries that intersect a GeoJSON object',
    documentation: 'Requires a 2dsphere index for anything but a small collection scan.',
    sortText: 'd203_geoIntersects',
    insertText: `{"\\$geoIntersects": {
    "\\$geometry": {
      type: "\${1:Polygon}",
      coordinates: \${2:[[[0,0],[0,1],[1,1],[0,0]]]}
    }
  }
}`
  },
  {
    label: '$bitsAllSet',
    operator: '$bitsAllSet',
    kind: 'operator',
    detail: 'Matches when every listed bit position is 1',
    documentation: 'Takes a bitmask, a positions array, or BinData.',
    sortText: 'd204_bitsAllSet',
    insertText: `{"\\$bitsAllSet": \${1:[0, 3]}}`
  },
  {
    label: '$bitsAnySet',
    operator: '$bitsAnySet',
    kind: 'operator',
    detail: 'Matches when any listed bit position is 1',
    documentation: 'Takes a bitmask, a positions array, or BinData.',
    sortText: 'd205_bitsAnySet',
    insertText: `{"\\$bitsAnySet": \${1:[0, 3]}}`
  },
  {
    label: '$bitsAllClear',
    operator: '$bitsAllClear',
    kind: 'operator',
    detail: 'Matches when every listed bit position is 0',
    documentation: 'Takes a bitmask, a positions array, or BinData.',
    sortText: 'd206_bitsAllClear',
    insertText: `{"\\$bitsAllClear": \${1:[0, 3]}}`
  },
  {
    label: '$bitsAnyClear',
    operator: '$bitsAnyClear',
    kind: 'operator',
    detail: 'Matches when any listed bit position is 0',
    documentation: 'Takes a bitmask, a positions array, or BinData.',
    sortText: 'd207_bitsAnyClear',
    insertText: `{"\\$bitsAnyClear": \${1:[0, 3]}}`
  },
  {
    label: '$rand',
    operator: '$rand',
    kind: 'operator',
    detail: 'Returns a random float between 0 and 1',
    documentation: 'Used inside $expr, most often with $lt to sample a fraction of a collection.',
    sortText: 'd208_rand',
    insertText: `{"\\$rand": {}}`
  },
  {
    label: '$comment',
    operator: '$comment',
    kind: 'operator',
    detail: 'Attaches a comment to the query',
    documentation:
      'The comment appears in the profiler and in currentOp, which is how you find this query again.',
    sortText: 'd209_comment',
    insertText: `{"\\$comment": "\${1:why this query exists}"}`
  }
];
