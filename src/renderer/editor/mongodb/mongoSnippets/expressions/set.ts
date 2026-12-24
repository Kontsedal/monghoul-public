/** Set aggregation expressions, which treat arrays as sets. */
import type { MongoSnippet } from '../types';

export const SET_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$setEquals',
    operator: '$setEquals',
    kind: 'expression',
    detail: 'Returns whether two arrays have the same distinct elements',
    documentation: 'Order and duplicates are ignored.',
    sortText: 'cxf01_setEquals',
    insertText: `{"\\$setEquals": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$setDifference',
    operator: '$setDifference',
    kind: 'expression',
    detail: 'Returns elements of the first array not in the second',
    documentation: 'Relative complement, treating both arrays as sets.',
    sortText: 'cxf02_setDifference',
    insertText: `{"\\$setDifference": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$setIsSubset',
    operator: '$setIsSubset',
    kind: 'expression',
    detail: 'Returns whether the first array is a subset of the second',
    documentation: 'True when every element of the first appears in the second.',
    sortText: 'cxf03_setIsSubset',
    insertText: `{"\\$setIsSubset": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$allElementsTrue',
    operator: '$allElementsTrue',
    kind: 'expression',
    detail: 'Returns whether every element of an array is truthy',
    documentation: 'False for an element that is false, null, 0 or undefined.',
    sortText: 'cxf04_allElementsTrue',
    insertText: `{"\\$allElementsTrue": ["\\$\${1:arrayField}"]}`
  },
  {
    label: '$anyElementTrue',
    operator: '$anyElementTrue',
    kind: 'expression',
    detail: 'Returns whether any element of an array is truthy',
    documentation: 'True when at least one element evaluates to true.',
    sortText: 'cxf05_anyElementTrue',
    insertText: `{"\\$anyElementTrue": ["\\$\${1:arrayField}"]}`
  }
];
