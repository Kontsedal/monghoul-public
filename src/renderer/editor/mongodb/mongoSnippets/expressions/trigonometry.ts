/** Trigonometric aggregation expressions. All angles are in radians. */
import type { MongoSnippet } from '../types';

export const TRIGONOMETRY_EXPRESSIONS: MongoSnippet[] = [
  {
    label: '$sin',
    operator: '$sin',
    kind: 'expression',
    detail: 'Returns the sine of an angle in radians',
    documentation: 'Use $degreesToRadians first if the input is in degrees.',
    sortText: 'cxg01_sin',
    insertText: `{"\\$sin": "\\$\${1:field}"}`
  },
  {
    label: '$cos',
    operator: '$cos',
    kind: 'expression',
    detail: 'Returns the cosine of an angle in radians',
    documentation: 'Use $degreesToRadians first if the input is in degrees.',
    sortText: 'cxg02_cos',
    insertText: `{"\\$cos": "\\$\${1:field}"}`
  },
  {
    label: '$tan',
    operator: '$tan',
    kind: 'expression',
    detail: 'Returns the tangent of an angle in radians',
    documentation: 'Use $degreesToRadians first if the input is in degrees.',
    sortText: 'cxg03_tan',
    insertText: `{"\\$tan": "\\$\${1:field}"}`
  },
  {
    label: '$asin',
    operator: '$asin',
    kind: 'expression',
    detail: 'Returns the inverse sine, in radians',
    documentation: 'Input must be between -1 and 1.',
    sortText: 'cxg04_asin',
    insertText: `{"\\$asin": "\\$\${1:field}"}`
  },
  {
    label: '$acos',
    operator: '$acos',
    kind: 'expression',
    detail: 'Returns the inverse cosine, in radians',
    documentation: 'Input must be between -1 and 1.',
    sortText: 'cxg05_acos',
    insertText: `{"\\$acos": "\\$\${1:field}"}`
  },
  {
    label: '$atan',
    operator: '$atan',
    kind: 'expression',
    detail: 'Returns the inverse tangent, in radians',
    documentation: 'Returns a value between -pi/2 and pi/2.',
    sortText: 'cxg06_atan',
    insertText: `{"\\$atan": "\\$\${1:field}"}`
  },
  {
    label: '$atan2',
    operator: '$atan2',
    kind: 'expression',
    detail: 'Returns the inverse tangent of y/x, in radians',
    documentation: 'Uses the signs of both arguments to pick the correct quadrant.',
    sortText: 'cxg07_atan2',
    insertText: `{"\\$atan2": ["\\$\${1:y}", "\\$\${2:x}"]}`
  },
  {
    label: '$sinh',
    operator: '$sinh',
    kind: 'expression',
    detail: 'Returns the hyperbolic sine of a value',
    documentation: 'Input is in radians.',
    sortText: 'cxg08_sinh',
    insertText: `{"\\$sinh": "\\$\${1:field}"}`
  },
  {
    label: '$cosh',
    operator: '$cosh',
    kind: 'expression',
    detail: 'Returns the hyperbolic cosine of a value',
    documentation: 'Input is in radians.',
    sortText: 'cxg09_cosh',
    insertText: `{"\\$cosh": "\\$\${1:field}"}`
  },
  {
    label: '$tanh',
    operator: '$tanh',
    kind: 'expression',
    detail: 'Returns the hyperbolic tangent of a value',
    documentation: 'Input is in radians.',
    sortText: 'cxg10_tanh',
    insertText: `{"\\$tanh": "\\$\${1:field}"}`
  },
  {
    label: '$asinh',
    operator: '$asinh',
    kind: 'expression',
    detail: 'Returns the inverse hyperbolic sine',
    documentation: 'Returns a value in radians.',
    sortText: 'cxg11_asinh',
    insertText: `{"\\$asinh": "\\$\${1:field}"}`
  },
  {
    label: '$acosh',
    operator: '$acosh',
    kind: 'expression',
    detail: 'Returns the inverse hyperbolic cosine',
    documentation: 'Input must be at least 1.',
    sortText: 'cxg12_acosh',
    insertText: `{"\\$acosh": "\\$\${1:field}"}`
  },
  {
    label: '$atanh',
    operator: '$atanh',
    kind: 'expression',
    detail: 'Returns the inverse hyperbolic tangent',
    documentation: 'Input must be between -1 and 1.',
    sortText: 'cxg13_atanh',
    insertText: `{"\\$atanh": "\\$\${1:field}"}`
  },
  {
    label: '$degreesToRadians',
    operator: '$degreesToRadians',
    kind: 'expression',
    detail: 'Converts degrees to radians',
    documentation: 'The usual first step before a trigonometric operator.',
    sortText: 'cxg14_degreesToRadians',
    insertText: `{"\\$degreesToRadians": "\\$\${1:field}"}`
  },
  {
    label: '$radiansToDegrees',
    operator: '$radiansToDegrees',
    kind: 'expression',
    detail: 'Converts radians to degrees',
    documentation: 'The usual last step after an inverse trigonometric operator.',
    sortText: 'cxg15_radiansToDegrees',
    insertText: `{"\\$radiansToDegrees": "\\$\${1:field}"}`
  }
];
