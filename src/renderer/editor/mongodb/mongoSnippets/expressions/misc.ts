/**
 * The aggregation expressions that do not form a family of their own — comparison, bitwise,
 * timestamp, data size, metadata, hashing, vector similarity and the encrypted-string operators.
 */
import type { MongoSnippet } from '../types';

export const MISC_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$cmp',
    operator: '$cmp',
    kind: 'expression',
    detail: 'Compares two values and returns -1, 0 or 1',
    documentation: 'Returns a three-way comparison rather than a boolean.',
    sortText: 'cxh01_cmp',
    insertText: `{"\\$cmp": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$meta',
    operator: '$meta',
    kind: 'expression',
    detail: 'Returns metadata attached to a document',
    documentation:
      'Access "textScore", "searchScore", "vectorSearchScore" or "indexKey" for the current document.',
    sortText: 'cxh02_meta',
    insertText: `{"\\$meta": "\${1:textScore}"}`
  },
  {
    label: '$unsetField',
    operator: '$unsetField',
    kind: 'expression',
    detail: 'Removes a field from a document',
    documentation:
      'The companion to $setField. Handles field names $getField cannot, such as ones containing a dot or starting with $.',
    sortText: 'cxh03_unsetField',
    insertText: `{"\\$unsetField": {
    field: "\${1:fieldName}",
    input: "\\$\\$ROOT"
  }
}`
  },
  {
    label: '$rand',
    operator: '$rand',
    kind: 'expression',
    detail: 'Returns a random float between 0 and 1',
    documentation: 'Re-evaluated per document, so it cannot be used for a stable sample.',
    sortText: 'cxh04_rand',
    insertText: `{"\\$rand": {}}`
  },
  {
    label: '$sampleRate',
    operator: '$sampleRate',
    kind: 'expression',
    detail: 'Randomly selects documents at the given rate',
    documentation: 'A $match convenience: {"$match": {"$sampleRate": 0.1}} keeps roughly a tenth.',
    sortText: 'cxh05_sampleRate',
    insertText: `{"\\$sampleRate": \${1:0.1}}`
  },
  {
    label: '$binarySize',
    operator: '$binarySize',
    kind: 'expression',
    detail: 'Returns the size of a string or binary value in bytes',
    documentation: 'Counts the bytes of the value itself, not of the enclosing document.',
    sortText: 'cxh07_binarySize',
    insertText: `{"\\$binarySize": "\\$\${1:field}"}`
  },
  {
    label: '$bsonSize',
    operator: '$bsonSize',
    kind: 'expression',
    detail: 'Returns the BSON size of a document in bytes',
    documentation: 'Pass $$ROOT to measure the whole document.',
    sortText: 'cxh08_bsonSize',
    insertText: `{"\\$bsonSize": "\\$\\$ROOT"}`
  },
  {
    label: '$tsSecond',
    operator: '$tsSecond',
    kind: 'expression',
    detail: 'Returns the seconds part of a BSON timestamp',
    documentation: 'Only valid on a Timestamp, not on a Date.',
    sortText: 'cxh09_tsSecond',
    insertText: `{"\\$tsSecond": "\\$\${1:timestampField}"}`
  },
  {
    label: '$tsIncrement',
    operator: '$tsIncrement',
    kind: 'expression',
    detail: 'Returns the increment part of a BSON timestamp',
    documentation: 'The ordinal that disambiguates timestamps within the same second.',
    sortText: 'cxh10_tsIncrement',
    insertText: `{"\\$tsIncrement": "\\$\${1:timestampField}"}`
  },
  {
    label: '$bitAnd',
    operator: '$bitAnd',
    kind: 'expression',
    detail: 'Returns the bitwise AND of integer values',
    documentation: 'Operates on int and long values.',
    sortText: 'cxh11_bitAnd',
    insertText: `{"\\$bitAnd": ["\\$\${1:field}", \${2:0}]}`
  },
  {
    label: '$bitOr',
    operator: '$bitOr',
    kind: 'expression',
    detail: 'Returns the bitwise OR of integer values',
    documentation: 'Operates on int and long values.',
    sortText: 'cxh12_bitOr',
    insertText: `{"\\$bitOr": ["\\$\${1:field}", \${2:0}]}`
  },
  {
    label: '$bitXor',
    operator: '$bitXor',
    kind: 'expression',
    detail: 'Returns the bitwise XOR of integer values',
    documentation: 'Operates on int and long values.',
    sortText: 'cxh13_bitXor',
    insertText: `{"\\$bitXor": ["\\$\${1:field}", \${2:0}]}`
  },
  {
    label: '$bitNot',
    operator: '$bitNot',
    kind: 'expression',
    detail: 'Returns the bitwise NOT of an integer value',
    documentation: 'Takes a single int or long operand.',
    sortText: 'cxh14_bitNot',
    insertText: `{"\\$bitNot": "\\$\${1:field}"}`
  },
  {
    label: '$accumulator',
    operator: '$accumulator',
    kind: 'expression',
    detail: 'Defines a custom accumulator in JavaScript',
    documentation:
      'Requires server-side scripting to be enabled. Prefer a built-in accumulator where one exists.',
    sortText: 'cxh15_accumulator',
    insertText: `{"\\$accumulator": {
    init: "function() { return \${1:0} }",
    accumulate: "function(state, value) { return state + value }",
    accumulateArgs: ["\\$\${2:field}"],
    merge: "function(a, b) { return a + b }",
    lang: "js"
  }
}`
  },
  {
    label: '$createObjectId',
    operator: '$createObjectId',
    kind: 'expression',
    detail: 'Generates a new ObjectId',
    documentation: 'Produces a fresh ObjectId per evaluation.',
    sortText: 'cxh16_createObjectId',
    insertText: `{"\\$createObjectId": {}}`
  },
  {
    label: '$hash',
    operator: '$hash',
    kind: 'expression',
    detail: 'Returns a hash of the input value',
    documentation: 'A stable hash, useful for bucketing or pseudonymising a field.',
    sortText: 'cxh17_hash',
    insertText: `{"\\$hash": "\\$\${1:field}"}`
  },
  {
    label: '$hexHash',
    operator: '$hexHash',
    kind: 'expression',
    detail: 'Returns a hash of the input value as a hex string',
    documentation: 'The hexadecimal spelling of $hash.',
    sortText: 'cxh18_hexHash',
    insertText: `{"\\$hexHash": "\\$\${1:field}"}`
  },
  {
    label: '$toHashedIndexKey',
    operator: '$toHashedIndexKey',
    kind: 'expression',
    detail: 'Returns the hashed index key for a value',
    documentation: 'Matches what a hashed index stores, so it can reproduce shard-key routing.',
    sortText: 'cxh19_toHashedIndexKey',
    insertText: `{"\\$toHashedIndexKey": "\\$\${1:field}"}`
  },
  {
    label: '$similarityCosine',
    operator: '$similarityCosine',
    kind: 'expression',
    detail: 'Returns the cosine similarity of two vectors',
    documentation: 'Scores two embedding arrays without running a vector index.',
    sortText: 'cxh20_similarityCosine',
    insertText: `{"\\$similarityCosine": ["\\$\${1:embedding}", \${2:queryVector}]}`
  },
  {
    label: '$similarityDotProduct',
    operator: '$similarityDotProduct',
    kind: 'expression',
    detail: 'Returns the dot-product similarity of two vectors',
    documentation: 'Assumes both vectors are normalized.',
    sortText: 'cxh21_similarityDotProduct',
    insertText: `{"\\$similarityDotProduct": ["\\$\${1:embedding}", \${2:queryVector}]}`
  },
  {
    label: '$similarityEuclidean',
    operator: '$similarityEuclidean',
    kind: 'expression',
    detail: 'Returns the Euclidean similarity of two vectors',
    documentation: 'Derived from the distance between two embedding arrays.',
    sortText: 'cxh22_similarityEuclidean',
    insertText: `{"\\$similarityEuclidean": ["\\$\${1:embedding}", \${2:queryVector}]}`
  },
  {
    label: '$encStrStartsWith',
    operator: '$encStrStartsWith',
    kind: 'expression',
    detail: 'Matches an encrypted string by prefix',
    documentation: 'Queryable Encryption only; the field must be encrypted for prefix search.',
    sortText: 'cxh23_encStrStartsWith',
    insertText: `{"\\$encStrStartsWith": {
    input: "\\$\${1:field}",
    prefix: "\${2:value}"
  }
}`
  },
  {
    label: '$encStrEndsWith',
    operator: '$encStrEndsWith',
    kind: 'expression',
    detail: 'Matches an encrypted string by suffix',
    documentation: 'Queryable Encryption only; the field must be encrypted for suffix search.',
    sortText: 'cxh24_encStrEndsWith',
    insertText: `{"\\$encStrEndsWith": {
    input: "\\$\${1:field}",
    suffix: "\${2:value}"
  }
}`
  },
  {
    label: '$encStrContains',
    operator: '$encStrContains',
    kind: 'expression',
    detail: 'Matches an encrypted string by substring',
    documentation: 'Queryable Encryption only; the field must be encrypted for substring search.',
    sortText: 'cxh25_encStrContains',
    insertText: `{"\\$encStrContains": {
    input: "\\$\${1:field}",
    substring: "\${2:value}"
  }
}`
  },
  {
    label: '$encStrNormalizedEq',
    operator: '$encStrNormalizedEq',
    kind: 'expression',
    detail: 'Matches an encrypted string ignoring case and diacritics',
    documentation: 'Queryable Encryption only.',
    sortText: 'cxh26_encStrNormalizedEq',
    insertText: `{"\\$encStrNormalizedEq": {
    input: "\\$\${1:field}",
    string: "\${2:value}"
  }
}`
  }
];
