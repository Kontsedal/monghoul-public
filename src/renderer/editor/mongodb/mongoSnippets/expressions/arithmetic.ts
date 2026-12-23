/** Arithmetic aggregation expressions. */
import type { MongoSnippet } from '../types';

export const ARITHMETIC_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$mod',
    operator: '$mod',
    kind: 'expression',
    detail: 'Divides two numbers and returns the remainder',
    documentation: 'Returns the remainder of the first number divided by the second.',
    sortText: 'cxa01_mod',
    insertText: `{"\\$mod": ["\\$\${1:dividend}", \${2:2}]}`
  },
  {
    label: '$pow',
    operator: '$pow',
    kind: 'expression',
    detail: 'Raises a number to the specified exponent',
    documentation: 'Returns the first argument raised to the power of the second.',
    sortText: 'cxa02_pow',
    insertText: `{"\\$pow": ["\\$\${1:field}", \${2:2}]}`
  },
  {
    label: '$sqrt',
    operator: '$sqrt',
    kind: 'expression',
    detail: 'Returns the square root of a number',
    documentation: 'Calculates the square root of a positive number.',
    sortText: 'cxa03_sqrt',
    insertText: `{"\\$sqrt": "\\$\${1:field}"}`
  },
  {
    label: '$exp',
    operator: '$exp',
    kind: 'expression',
    detail: 'Raises e to the specified exponent',
    documentation: 'Returns Euler’s number raised to the given power.',
    sortText: 'cxa04_exp',
    insertText: `{"\\$exp": "\\$\${1:field}"}`
  },
  {
    label: '$ln',
    operator: '$ln',
    kind: 'expression',
    detail: 'Returns the natural logarithm of a number',
    documentation: 'Calculates the natural log (base e) of a number.',
    sortText: 'cxa05_ln',
    insertText: `{"\\$ln": "\\$\${1:field}"}`
  },
  {
    label: '$log',
    operator: '$log',
    kind: 'expression',
    detail: 'Returns the log of a number in the specified base',
    documentation:
      'Calculates the logarithm of the first argument in the base given by the second.',
    sortText: 'cxa06_log',
    insertText: `{"\\$log": ["\\$\${1:field}", \${2:10}]}`
  },
  {
    label: '$log10',
    operator: '$log10',
    kind: 'expression',
    detail: 'Returns the base-10 logarithm of a number',
    documentation: 'Calculates the log base 10 of a number.',
    sortText: 'cxa07_log10',
    insertText: `{"\\$log10": "\\$\${1:field}"}`
  },
  {
    label: '$trunc',
    operator: '$trunc',
    kind: 'expression',
    detail: 'Truncates a number toward zero',
    documentation: 'Drops the fractional part, optionally keeping a number of decimal places.',
    sortText: 'cxa08_trunc',
    insertText: `{"\\$trunc": ["\\$\${1:field}", \${2:0}]}`
  },
  {
    label: '$sigmoid',
    operator: '$sigmoid',
    kind: 'expression',
    detail: 'Applies the sigmoid function to a number',
    documentation: 'Returns 1 / (1 + e^-x). Used to normalize a score into the 0–1 range.',
    sortText: 'cxa09_sigmoid',
    insertText: `{"\\$sigmoid": "\\$\${1:score}"}`
  }
];
