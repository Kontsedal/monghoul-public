/**
 * The option keys of each aggregation EXPRESSION that takes a document body.
 *
 * The family with no type behind it anywhere: every expression position in the injected
 * `.d.ts` is `any`, so these keys exist in this file and nowhere else.
 */
import type { OperatorField } from './types';

export const EXPRESSION_SCHEMAS: Record<string, OperatorField[]> = {
  $cond: [
    {
      name: 'if',
      detail: 'expression',
      documentation: 'The condition to evaluate',
      required: true
    },
    {
      name: 'then',
      detail: 'expression',
      documentation: 'Value when the condition is true',
      required: true
    },
    {
      name: 'else',
      detail: 'expression',
      documentation: 'Value when the condition is false',
      required: true
    }
  ],
  $switch: [
    {
      name: 'branches',
      detail: 'document[]',
      documentation: 'Each branch is a case and then pair, evaluated in order',
      required: true,
      fields: [
        {
          name: 'case',
          detail: 'expression',
          documentation: 'Evaluated as a boolean; the first branch whose case is true wins',
          required: true
        },
        {
          name: 'then',
          detail: 'expression',
          documentation: 'The value returned when this branch wins',
          required: true
        }
      ]
    },
    {
      name: 'default',
      detail: 'expression',
      documentation: 'Value when no branch matches; without it a miss is an error'
    }
  ],
  $filter: [
    { name: 'input', detail: 'array', documentation: 'The array to filter', required: true },
    {
      name: 'as',
      detail: 'string',
      documentation: 'Name of the element variable, this by default'
    },
    {
      name: 'cond',
      detail: 'expression',
      documentation: 'Kept when it evaluates to true',
      required: true
    },
    { name: 'limit', detail: 'number', documentation: 'Stop after this many matches' }
  ],
  $map: [
    { name: 'input', detail: 'array', documentation: 'The array to transform', required: true },
    {
      name: 'as',
      detail: 'string',
      documentation: 'Name of the element variable, this by default'
    },
    { name: 'in', detail: 'expression', documentation: 'Applied to each element', required: true }
  ],
  $reduce: [
    { name: 'input', detail: 'array', documentation: 'The array to fold', required: true },
    {
      name: 'initialValue',
      detail: 'expression',
      documentation: 'The starting accumulator value',
      required: true
    },
    {
      name: 'in',
      detail: 'expression',
      documentation: 'Combines $$value and $$this',
      required: true
    }
  ],
  $let: [
    {
      name: 'vars',
      detail: 'document',
      documentation: 'Variables to bind, referenced as $$name',
      required: true,
      // A map of variable NAMES the user chooses.
      dynamicKeys: true
    },
    {
      name: 'in',
      detail: 'expression',
      documentation: 'Evaluated with those variables in scope',
      required: true
    }
  ],
  $function: [
    {
      name: 'body',
      detail: 'string',
      documentation: 'A JavaScript function; requires server-side scripting',
      required: true
    },
    { name: 'args', detail: 'array', documentation: 'Arguments passed to it', required: true },
    { name: 'lang', detail: 'string', documentation: 'Always "js"', required: true }
  ],
  $accumulator: [
    { name: 'init', detail: 'string', documentation: 'Returns the initial state', required: true },
    { name: 'initArgs', detail: 'array', documentation: 'Arguments passed to init' },
    {
      name: 'accumulate',
      detail: 'string',
      documentation: 'Folds one document into the state',
      required: true
    },
    {
      name: 'accumulateArgs',
      detail: 'array',
      documentation: 'Arguments passed to accumulate',
      required: true
    },
    {
      name: 'merge',
      detail: 'string',
      documentation: 'Combines two states across shards',
      required: true
    },
    { name: 'finalize', detail: 'string', documentation: 'Turns the final state into the result' },
    { name: 'lang', detail: 'string', documentation: 'Always "js"', required: true }
  ],
  $dateToString: [
    { name: 'date', detail: 'date', documentation: 'The date to format', required: true },
    { name: 'format', detail: 'string', documentation: 'Format specifiers such as %Y-%m-%d' },
    { name: 'timezone', detail: 'string', documentation: 'Olson name or UTC offset' },
    { name: 'onNull', detail: 'expression', documentation: 'Returned when date is null or missing' }
  ],
  $dateFromString: [
    { name: 'dateString', detail: 'string', documentation: 'The string to parse', required: true },
    { name: 'format', detail: 'string', documentation: 'Expected format of the input' },
    { name: 'timezone', detail: 'string', documentation: 'Applied when the string carries none' },
    { name: 'onError', detail: 'expression', documentation: 'Returned when parsing fails' },
    {
      name: 'onNull',
      detail: 'expression',
      documentation: 'Returned when dateString is null or missing'
    }
  ],
  $dateToParts: [
    { name: 'date', detail: 'date', documentation: 'The date to decompose', required: true },
    { name: 'timezone', detail: 'string', documentation: 'Olson name or UTC offset' },
    { name: 'iso8601', detail: 'boolean', documentation: 'Return ISO week-date parts instead' }
  ],
  $dateFromParts: [
    { name: 'year', detail: 'number', documentation: 'Calendar year; use with month and day' },
    {
      name: 'isoWeekYear',
      detail: 'number',
      documentation: 'ISO year; use with isoWeek and isoDayOfWeek'
    },
    { name: 'month', detail: 'number', documentation: '1 through 12' },
    { name: 'day', detail: 'number', documentation: '1 through 31' },
    { name: 'isoWeek', detail: 'number', documentation: '1 through 53' },
    { name: 'isoDayOfWeek', detail: 'number', documentation: '1 (Monday) through 7' },
    { name: 'hour', detail: 'number', documentation: '0 through 23' },
    { name: 'minute', detail: 'number', documentation: '0 through 59' },
    { name: 'second', detail: 'number', documentation: '0 through 59' },
    { name: 'millisecond', detail: 'number', documentation: '0 through 999' },
    { name: 'timezone', detail: 'string', documentation: 'Olson name or UTC offset' }
  ],
  $dateAdd: [
    { name: 'startDate', detail: 'date', documentation: 'The date to add to', required: true },
    {
      name: 'unit',
      detail: 'string',
      documentation: 'year, quarter, month, week, day, hour, minute, second or millisecond',
      required: true
    },
    { name: 'amount', detail: 'number', documentation: 'How many units to add', required: true },
    { name: 'timezone', detail: 'string', documentation: 'Applied for calendar-aware units' }
  ],
  $dateSubtract: [
    {
      name: 'startDate',
      detail: 'date',
      documentation: 'The date to subtract from',
      required: true
    },
    {
      name: 'unit',
      detail: 'string',
      documentation: 'year, quarter, month, week, day, hour, minute, second or millisecond',
      required: true
    },
    {
      name: 'amount',
      detail: 'number',
      documentation: 'How many units to subtract',
      required: true
    },
    { name: 'timezone', detail: 'string', documentation: 'Applied for calendar-aware units' }
  ],
  $dateDiff: [
    { name: 'startDate', detail: 'date', documentation: 'The earlier date', required: true },
    { name: 'endDate', detail: 'date', documentation: 'The later date', required: true },
    { name: 'unit', detail: 'string', documentation: 'The unit to measure in', required: true },
    { name: 'timezone', detail: 'string', documentation: 'Applied for calendar-aware units' },
    {
      name: 'startOfWeek',
      detail: 'string',
      documentation: 'Which day starts a week, when unit is week'
    }
  ],
  $dateTrunc: [
    { name: 'date', detail: 'date', documentation: 'The date to truncate', required: true },
    { name: 'unit', detail: 'string', documentation: 'The unit to truncate to', required: true },
    { name: 'binSize', detail: 'number', documentation: 'Truncate to a multiple of the unit' },
    { name: 'timezone', detail: 'string', documentation: 'Olson name or UTC offset' },
    {
      name: 'startOfWeek',
      detail: 'string',
      documentation: 'Which day starts a week, when unit is week'
    }
  ],
  $convert: [
    { name: 'input', detail: 'expression', documentation: 'The value to convert', required: true },
    {
      name: 'to',
      detail: 'string | document',
      documentation: 'Target BSON type name, or a document with subtype',
      required: true,
      // The object form is exactly two keys — "An object containing the fields `to.type` and
      // `to.subtype`. Use this format to convert to `binData`". Without them the brace fell
      // through to the expression family, in a slot whose whole vocabulary is these two.
      fields: [
        {
          name: 'type',
          detail: 'string | int',
          documentation: 'The target BSON type, by name or numeric identifier.',
          required: true
        },
        {
          name: 'subtype',
          detail: 'int',
          documentation: 'The binData subtype, when converting to binData. Defaults to 0.'
        }
      ]
    },
    {
      name: 'format',
      detail: 'string',
      documentation: 'Binary encoding, when converting to or from binData'
    },
    { name: 'byteOrder', detail: 'string', documentation: 'big or little, for numeric binData' },
    { name: 'onError', detail: 'expression', documentation: 'Returned instead of failing' },
    {
      name: 'onNull',
      detail: 'expression',
      documentation: 'Returned when input is null or missing'
    }
  ],
  $regexMatch: [
    { name: 'input', detail: 'string', documentation: 'The string to test', required: true },
    { name: 'regex', detail: 'regex | string', documentation: 'The pattern', required: true },
    { name: 'options', detail: 'string', documentation: 'Regex flags such as i or m' }
  ],
  $regexFind: [
    { name: 'input', detail: 'string', documentation: 'The string to search', required: true },
    { name: 'regex', detail: 'regex | string', documentation: 'The pattern', required: true },
    { name: 'options', detail: 'string', documentation: 'Regex flags such as i or m' }
  ],
  $regexFindAll: [
    { name: 'input', detail: 'string', documentation: 'The string to search', required: true },
    { name: 'regex', detail: 'regex | string', documentation: 'The pattern', required: true },
    { name: 'options', detail: 'string', documentation: 'Regex flags such as i or m' }
  ],
  $replaceOne: [
    { name: 'input', detail: 'string', documentation: 'The string to search', required: true },
    { name: 'find', detail: 'string', documentation: 'The substring to replace', required: true },
    {
      name: 'replacement',
      detail: 'string',
      documentation: 'What to put in its place',
      required: true
    }
  ],
  $replaceAll: [
    { name: 'input', detail: 'string', documentation: 'The string to search', required: true },
    { name: 'find', detail: 'string', documentation: 'The substring to replace', required: true },
    {
      name: 'replacement',
      detail: 'string',
      documentation: 'What to put in its place',
      required: true
    }
  ],
  $trim: [
    { name: 'input', detail: 'string', documentation: 'The string to trim', required: true },
    { name: 'chars', detail: 'string', documentation: 'Characters to remove instead of whitespace' }
  ],
  $ltrim: [
    { name: 'input', detail: 'string', documentation: 'The string to trim', required: true },
    { name: 'chars', detail: 'string', documentation: 'Characters to remove instead of whitespace' }
  ],
  $rtrim: [
    { name: 'input', detail: 'string', documentation: 'The string to trim', required: true },
    { name: 'chars', detail: 'string', documentation: 'Characters to remove instead of whitespace' }
  ],
  $getField: [
    {
      name: 'field',
      detail: 'string',
      documentation: 'The field name, including one a dotted path cannot reach',
      required: true
    },
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The document to read from, $$CURRENT by default'
    }
  ],
  $setField: [
    { name: 'field', detail: 'string', documentation: 'The field name to set', required: true },
    {
      name: 'input',
      detail: 'expression',
      documentation: 'The document to modify',
      required: true
    },
    {
      name: 'value',
      detail: 'expression',
      documentation: 'The new value, or $$REMOVE to delete the field',
      required: true
    }
  ],
  $unsetField: [
    { name: 'field', detail: 'string', documentation: 'The field name to remove', required: true },
    { name: 'input', detail: 'expression', documentation: 'The document to modify', required: true }
  ],
  $sortArray: [
    { name: 'input', detail: 'array', documentation: 'The array to sort', required: true },
    {
      name: 'sortBy',
      detail: 'document | number',
      documentation: 'A field specification, or 1 / -1 for scalars',
      required: true,
      // In its document form, a map of field NAMES to directions.
      dynamicKeys: true
    }
  ],
  $zip: [
    { name: 'inputs', detail: 'array[]', documentation: 'The arrays to transpose', required: true },
    {
      name: 'useLongestLength',
      detail: 'boolean',
      documentation: 'Pad to the longest input instead of the shortest'
    },
    { name: 'defaults', detail: 'array', documentation: 'Padding values, one per input' }
  ],
  $encStrStartsWith: [
    { name: 'input', detail: 'string', documentation: 'The encrypted field', required: true },
    { name: 'prefix', detail: 'string', documentation: 'The prefix to match', required: true }
  ],
  $encStrEndsWith: [
    { name: 'input', detail: 'string', documentation: 'The encrypted field', required: true },
    { name: 'suffix', detail: 'string', documentation: 'The suffix to match', required: true }
  ],
  $encStrContains: [
    { name: 'input', detail: 'string', documentation: 'The encrypted field', required: true },
    { name: 'substring', detail: 'string', documentation: 'The substring to match', required: true }
  ],
  $encStrNormalizedEq: [
    { name: 'input', detail: 'string', documentation: 'The encrypted field', required: true },
    {
      name: 'string',
      detail: 'string',
      documentation: 'The value to compare, ignoring case and diacritics',
      required: true
    }
  ]
};
