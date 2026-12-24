/** Type-conversion aggregation expressions. */
import type { MongoSnippet } from '../types';

export const TYPE_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$toBool',
    operator: '$toBool',
    kind: 'expression',
    detail: 'Converts a value to a boolean',
    documentation: 'Shorthand for $convert to bool. Returns null for null or missing input.',
    sortText: 'cxe01_toBool',
    insertText: `{"\\$toBool": "\\$\${1:field}"}`
  },
  {
    label: '$toLong',
    operator: '$toLong',
    kind: 'expression',
    detail: 'Converts a value to a 64-bit integer',
    documentation: 'Shorthand for $convert to long. Errors when the value does not fit.',
    sortText: 'cxe02_toLong',
    insertText: `{"\\$toLong": "\\$\${1:field}"}`
  },
  {
    label: '$toDouble',
    operator: '$toDouble',
    kind: 'expression',
    detail: 'Converts a value to a double',
    documentation: 'Shorthand for $convert to double.',
    sortText: 'cxe03_toDouble',
    insertText: `{"\\$toDouble": "\\$\${1:field}"}`
  },
  {
    label: '$toDecimal',
    operator: '$toDecimal',
    kind: 'expression',
    detail: 'Converts a value to a 128-bit decimal',
    documentation: 'Shorthand for $convert to decimal. The right target for money.',
    sortText: 'cxe04_toDecimal',
    insertText: `{"\\$toDecimal": "\\$\${1:field}"}`
  },
  {
    label: '$toObjectId',
    operator: '$toObjectId',
    kind: 'expression',
    detail: 'Converts a value to an ObjectId',
    documentation:
      'Shorthand for $convert to objectId. The input must be a 24-character hex string.',
    sortText: 'cxe05_toObjectId',
    insertText: `{"\\$toObjectId": "\\$\${1:field}"}`
  },
  {
    label: '$toUUID',
    operator: '$toUUID',
    kind: 'expression',
    detail: 'Converts a string to a UUID',
    documentation: 'Shorthand for $convert to a Binary subtype-4 UUID.',
    sortText: 'cxe06_toUUID',
    insertText: `{"\\$toUUID": "\\$\${1:field}"}`
  },
  {
    label: '$toArray',
    operator: '$toArray',
    kind: 'expression',
    detail: 'Converts a value to an array',
    documentation: 'Wraps a scalar in a single-element array and leaves an array untouched.',
    sortText: 'cxe07_toArray',
    insertText: `{"\\$toArray": "\\$\${1:field}"}`
  },
  {
    label: '$toObject',
    operator: '$toObject',
    kind: 'expression',
    detail: 'Converts an array of key/value pairs to a document',
    documentation: 'The inverse of $objectToArray, as a conversion shorthand.',
    sortText: 'cxe08_toObject',
    insertText: `{"\\$toObject": "\\$\${1:field}"}`
  }
];
