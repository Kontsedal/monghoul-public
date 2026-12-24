/** Array aggregation expressions. */
import type { MongoSnippet } from '../types';

export const ARRAY_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$in',
    operator: '$in',
    kind: 'expression',
    detail: 'Returns whether a value is in an array',
    documentation:
      'Aggregation-expression form: returns true when the first argument is an element of the second. Not the query operator of the same name.',
    sortText: 'cxb01_in',
    insertText: `{"\\$in": ["\\$\${1:value}", "\\$\${2:arrayField}"]}`
  },
  {
    label: '$indexOfArray',
    operator: '$indexOfArray',
    kind: 'expression',
    detail: 'Returns the index of the first matching array element',
    documentation: 'Searches an array for a value and returns its index, or -1.',
    sortText: 'cxb02_indexOfArray',
    insertText: `{"\\$indexOfArray": ["\\$\${1:arrayField}", \${2:value}]}`
  },
  {
    label: '$range',
    operator: '$range',
    kind: 'expression',
    detail: 'Generates a sequence of numbers',
    documentation:
      'Builds an array of integers from start to end, exclusive, with an optional step.',
    sortText: 'cxb03_range',
    insertText: `{"\\$range": [\${1:0}, \${2:10}, \${3:1}]}`
  },
  {
    label: '$reverseArray',
    operator: '$reverseArray',
    kind: 'expression',
    detail: 'Returns an array in reverse order',
    documentation: 'Reverses the element order of the given array.',
    sortText: 'cxb04_reverseArray',
    insertText: `{"\\$reverseArray": "\\$\${1:arrayField}"}`
  },
  {
    label: '$sortArray',
    operator: '$sortArray',
    kind: 'expression',
    detail: 'Sorts an array by a specification',
    documentation:
      'Sorts array elements. Use a field specification for documents, or 1 / -1 for scalars.',
    sortText: 'cxb05_sortArray',
    insertText: `{"\\$sortArray": {
    input: "\\$\${1:arrayField}",
    sortBy: { \${2:field}: \${3:1} }
  }
}`
  },
  {
    label: '$zip',
    operator: '$zip',
    kind: 'expression',
    detail: 'Merges arrays element by element',
    documentation: 'Transposes several arrays into an array of tuples.',
    sortText: 'cxb06_zip',
    insertText: `{"\\$zip": {
    inputs: ["\\$\${1:first}", "\\$\${2:second}"],
    useLongestLength: \${3:false}
  }
}`
  },
  {
    label: '$firstN',
    operator: '$firstN',
    kind: 'expression',
    detail: 'Returns the first N elements of an array',
    documentation: 'Takes the leading N elements. Also usable as an accumulator in $group.',
    sortText: 'cxb07_firstN',
    insertText: `{"\\$firstN": {
    input: "\\$\${1:arrayField}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$lastN',
    operator: '$lastN',
    kind: 'expression',
    detail: 'Returns the last N elements of an array',
    documentation: 'Takes the trailing N elements. Also usable as an accumulator in $group.',
    sortText: 'cxb08_lastN',
    insertText: `{"\\$lastN": {
    input: "\\$\${1:arrayField}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$maxN',
    operator: '$maxN',
    kind: 'expression',
    detail: 'Returns the N largest values',
    documentation: 'Takes the N highest values from an array, ignoring nulls and missing values.',
    sortText: 'cxb09_maxN',
    insertText: `{"\\$maxN": {
    input: "\\$\${1:arrayField}",
    n: \${2:3}
  }
}`
  },
  {
    label: '$minN',
    operator: '$minN',
    kind: 'expression',
    detail: 'Returns the N smallest values',
    documentation: 'Takes the N lowest values from an array, ignoring nulls and missing values.',
    sortText: 'cxb10_minN',
    insertText: `{"\\$minN": {
    input: "\\$\${1:arrayField}",
    n: \${2:3}
  }
}`
  }
];
