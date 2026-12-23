/** The option keys of each `$setWindowFields` window operator. */
import type { OperatorField } from './types';

export const WINDOW_SCHEMAS: Record<string, OperatorField[]> = {
  $shift: [
    {
      name: 'output',
      detail: 'expression',
      documentation: 'The value to read from the other document',
      required: true
    },
    {
      name: 'by',
      detail: 'number',
      documentation: 'Offset; negative looks back, positive looks forward',
      required: true
    },
    {
      name: 'default',
      detail: 'expression',
      documentation: 'Used when the offset falls outside the partition'
    }
  ],
  $expMovingAvg: [
    { name: 'input', detail: 'expression', documentation: 'The value to average', required: true },
    { name: 'N', detail: 'number', documentation: 'Number of documents to weight over' },
    {
      name: 'alpha',
      detail: 'number',
      documentation: 'Smoothing factor between 0 and 1; use instead of N'
    }
  ],
  $derivative: [
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The value to differentiate',
      required: true
    },
    { name: 'unit', detail: 'string', documentation: 'Time unit, when sortBy is a date' }
  ],
  $integral: [
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The value to integrate',
      required: true
    },
    { name: 'unit', detail: 'string', documentation: 'Time unit, when sortBy is a date' }
  ],
  $minMaxScaler: [
    { name: 'input', detail: 'expression', documentation: 'The value to rescale', required: true },
    {
      name: 'min',
      detail: 'number',
      documentation: 'Lower bound of the output range, 0 by default'
    },
    {
      name: 'max',
      detail: 'number',
      documentation: 'Upper bound of the output range, 1 by default'
    }
  ]
};
