/** The option keys of each accumulator that takes a document body. */
import type { OperatorField } from './types';

export const ACCUMULATOR_SCHEMAS: Record<string, OperatorField[]> = {
  $top: [
    {
      name: 'sortBy',
      detail: 'document',
      // A map of field NAMES to directions.
      dynamicKeys: true,
      documentation: 'Order used to pick the top document',
      required: true
    },
    {
      name: 'output',
      detail: 'expression',
      documentation: 'What to return from it',
      required: true
    }
  ],
  $bottom: [
    {
      name: 'sortBy',
      detail: 'document',
      // A map of field NAMES to directions.
      dynamicKeys: true,
      documentation: 'Order used to pick the bottom document',
      required: true
    },
    {
      name: 'output',
      detail: 'expression',
      documentation: 'What to return from it',
      required: true
    }
  ],
  $topN: [
    { name: 'n', detail: 'number', documentation: 'How many documents to return', required: true },
    {
      name: 'sortBy',
      detail: 'document',
      // A map of field NAMES to directions.
      dynamicKeys: true,
      documentation: 'Order used to pick them',
      required: true
    },
    {
      name: 'output',
      detail: 'expression',
      documentation: 'What to return from each',
      required: true
    }
  ],
  $bottomN: [
    { name: 'n', detail: 'number', documentation: 'How many documents to return', required: true },
    {
      name: 'sortBy',
      detail: 'document',
      // A map of field NAMES to directions.
      dynamicKeys: true,
      documentation: 'Order used to pick them',
      required: true
    },
    {
      name: 'output',
      detail: 'expression',
      documentation: 'What to return from each',
      required: true
    }
  ],
  $firstN: [
    { name: 'input', detail: 'expression', documentation: 'The value to collect', required: true },
    { name: 'n', detail: 'number', documentation: 'How many to keep', required: true }
  ],
  $lastN: [
    { name: 'input', detail: 'expression', documentation: 'The value to collect', required: true },
    { name: 'n', detail: 'number', documentation: 'How many to keep', required: true }
  ],
  $maxN: [
    { name: 'input', detail: 'expression', documentation: 'The value to collect', required: true },
    { name: 'n', detail: 'number', documentation: 'How many to keep', required: true }
  ],
  $minN: [
    { name: 'input', detail: 'expression', documentation: 'The value to collect', required: true },
    { name: 'n', detail: 'number', documentation: 'How many to keep', required: true }
  ],
  $median: [
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The values to summarize',
      required: true
    },
    { name: 'method', detail: 'string', documentation: 'Always "approximate"', required: true }
  ],
  $percentile: [
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The values to summarize',
      required: true
    },
    { name: 'p', detail: 'number[]', documentation: 'Fractions between 0 and 1', required: true },
    { name: 'method', detail: 'string', documentation: 'Always "approximate"', required: true }
  ]
};
