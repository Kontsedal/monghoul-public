/**
 * The operators MongoDB documents as "expressions associated with accumulators", in their
 * expression shape (`{ $max: ["$a", "$b"] }` in a `$project`), beside the accumulator shape (`{
 * $max: "$price" }` in `$group`). A separate list from `EXPRESSIONS`, so a `$group` list does not
 * show two `$max` entries; the providers offer it only where accumulators are not taken.
 */
import type { MongoSnippet } from '../types';

export const ACCUMULATOR_FORM_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$sum',
    operator: '$sum',
    kind: 'expression',
    detail: 'Adds numbers, or the numbers in an array',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression. Non-numeric values are ignored.',
    sortText: 'cxi01_sum',
    insertText: `{"\\$sum": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$avg',
    operator: '$avg',
    kind: 'expression',
    detail: 'Averages numbers, or the numbers in an array',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression. Non-numeric values are ignored.',
    sortText: 'cxi02_avg',
    insertText: `{"\\$avg": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$max',
    operator: '$max',
    kind: 'expression',
    detail: 'The largest of the given values',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression.',
    sortText: 'cxi03_max',
    insertText: `{"\\$max": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$min',
    operator: '$min',
    kind: 'expression',
    detail: 'The smallest of the given values',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression.',
    sortText: 'cxi04_min',
    insertText: `{"\\$min": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$stdDevPop',
    operator: '$stdDevPop',
    kind: 'expression',
    detail: 'Population standard deviation of the given values',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression.',
    sortText: 'cxi05_stdDevPop',
    insertText: `{"\\$stdDevPop": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$stdDevSamp',
    operator: '$stdDevSamp',
    kind: 'expression',
    detail: 'Sample standard deviation of the given values',
    documentation:
      'The expression form: takes an array of expressions, or one array-valued expression.',
    sortText: 'cxi06_stdDevSamp',
    insertText: `{"\\$stdDevSamp": ["\\$\${1:first}", "\\$\${2:second}"]}`
  },
  {
    label: '$median',
    operator: '$median',
    kind: 'expression',
    detail: 'The 50th percentile of the given values',
    documentation:
      'The expression form: `input` takes an array of expressions. `method` is always "approximate".',
    sortText: 'cxi07_median',
    insertText: `{"\\$median": {
    input: \${1:["\\$a", "\\$b"]},
    method: "approximate"
  }
}`
  },
  {
    label: '$percentile',
    operator: '$percentile',
    kind: 'expression',
    detail: 'The requested percentiles of the given values',
    documentation:
      'The expression form: `input` takes an array of expressions, `p` an array of fractions between 0 and 1.',
    sortText: 'cxi08_percentile',
    insertText: `{"\\$percentile": {
    input: \${1:["\\$a", "\\$b"]},
    p: [\${2:0.5}, \${3:0.95}],
    method: "approximate"
  }
}`
  }
];
