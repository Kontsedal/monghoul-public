/**
 * Operators valid ONLY inside `$setWindowFields.output`.
 *
 * Every accumulator is also valid there; these are the ones defined by a document’s position
 * within its sorted partition, which is why they exist nowhere else.
 */
import type { MongoSnippet } from './types';

export const WINDOW_OPERATORS: MongoSnippet[] = [
  {
    label: '$rank',
    operator: '$rank',
    kind: 'accumulator',
    detail: 'Position in the partition, with gaps after ties',
    documentation: 'Documents that tie share a rank and the next rank skips ahead.',
    sortText: 'w01_rank',
    insertText: `{"\\$rank": {}}`
  },
  {
    label: '$denseRank',
    operator: '$denseRank',
    kind: 'accumulator',
    detail: 'Position in the partition, without gaps after ties',
    documentation: 'Documents that tie share a rank and the next rank still increments by one.',
    sortText: 'w02_denseRank',
    insertText: `{"\\$denseRank": {}}`
  },
  {
    label: '$documentNumber',
    operator: '$documentNumber',
    kind: 'accumulator',
    detail: 'Sequential position in the partition',
    documentation: 'Numbers every document from 1, breaking ties arbitrarily.',
    sortText: 'w03_documentNumber',
    insertText: `{"\\$documentNumber": {}}`
  },
  {
    label: '$shift',
    operator: '$shift',
    kind: 'accumulator',
    detail: 'Reads a value from another document in the partition',
    documentation: 'A positive "by" looks forward, a negative one looks back.',
    sortText: 'w04_shift',
    insertText: `{"\\$shift": {
    output: "\\$\${1:field}",
    by: \${2:-1},
    default: \${3:null}
  }
}`
  },
  {
    label: '$expMovingAvg',
    operator: '$expMovingAvg',
    kind: 'accumulator',
    detail: 'Exponential moving average over the window',
    documentation: 'Give either N (document count) or alpha (smoothing factor), never both.',
    sortText: 'w05_expMovingAvg',
    insertText: `{"\\$expMovingAvg": {
    input: "\\$\${1:field}",
    N: \${2:3}
  }
}`
  },
  {
    label: '$derivative',
    operator: '$derivative',
    kind: 'accumulator',
    detail: 'Rate of change across the window',
    documentation: 'Requires a sortBy on the stage. Give unit when sorting by a date.',
    sortText: 'w06_derivative',
    insertText: `{"\\$derivative": {
    input: "\\$\${1:field}",
    unit: "\${2:second}"
  }
}`
  },
  {
    label: '$integral',
    operator: '$integral',
    kind: 'accumulator',
    detail: 'Area under the curve across the window',
    documentation: 'Requires a sortBy on the stage. Give unit when sorting by a date.',
    sortText: 'w07_integral',
    insertText: `{"\\$integral": {
    input: "\\$\${1:field}",
    unit: "\${2:second}"
  }
}`
  },
  {
    label: '$linearFill',
    operator: '$linearFill',
    kind: 'accumulator',
    detail: 'Fills null gaps by linear interpolation',
    documentation: 'Values between two known points are interpolated; leading gaps stay null.',
    sortText: 'w08_linearFill',
    insertText: `{"\\$linearFill": "\\$\${1:field}"}`
  },
  {
    label: '$locf',
    operator: '$locf',
    kind: 'accumulator',
    detail: 'Fills null gaps with the last observed value',
    documentation: 'Last observation carried forward. Leaves a leading gap null.',
    sortText: 'w09_locf',
    insertText: `{"\\$locf": "\\$\${1:field}"}`
  },
  {
    label: '$covariancePop',
    operator: '$covariancePop',
    kind: 'accumulator',
    detail: 'Population covariance of two expressions',
    documentation: 'Takes a two-element array of expressions.',
    sortText: 'w10_covariancePop',
    insertText: `{"\\$covariancePop": ["\\$\${1:x}", "\\$\${2:y}"]}`
  },
  {
    label: '$covarianceSamp',
    operator: '$covarianceSamp',
    kind: 'accumulator',
    detail: 'Sample covariance of two expressions',
    documentation: 'Takes a two-element array of expressions.',
    sortText: 'w11_covarianceSamp',
    insertText: `{"\\$covarianceSamp": ["\\$\${1:x}", "\\$\${2:y}"]}`
  },
  {
    label: '$minMaxScaler',
    operator: '$minMaxScaler',
    kind: 'accumulator',
    detail: 'Rescales values into a fixed range across the window',
    documentation: 'Maps the window’s minimum and maximum onto min and max, 0 and 1 by default.',
    sortText: 'w12_minMaxScaler',
    insertText: `{"\\$minMaxScaler": {
    input: "\\$\${1:field}",
    min: \${2:0},
    max: \${3:1}
  }
}`
  }
];
