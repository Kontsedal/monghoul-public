/** The mongo-shell value constructors, offered as plain identifiers rather than after `$`. */
import type { ShellConstructor } from './types';

export const SHELL_CONSTRUCTORS: ShellConstructor[] = [
  {
    label: 'ObjectId',
    insertText: 'ObjectId("${1}")',
    detail: 'MongoDB ObjectId',
    documentation:
      'Creates an ObjectId. Pass a 24-char hex string or omit for a new random ObjectId.',
    filterText: 'ObjectId'
  },
  {
    label: 'NumberLong',
    insertText: 'NumberLong(${1:0})',
    detail: '64-bit integer',
    documentation:
      'Creates a 64-bit integer (Long). Use for large integers that exceed JavaScript number precision.',
    filterText: 'NumberLong'
  },
  {
    label: 'NumberDecimal',
    insertText: 'NumberDecimal("${1:0.0}")',
    detail: '128-bit decimal',
    documentation:
      'Creates a 128-bit decimal (Decimal128). Use for precise decimal arithmetic (e.g. currency).',
    filterText: 'NumberDecimal'
  },
  {
    label: 'NumberInt',
    insertText: 'NumberInt(${1:0})',
    detail: '32-bit integer',
    documentation: 'Creates a 32-bit integer. Use when you need to store an explicit int32 value.',
    filterText: 'NumberInt'
  },
  {
    label: 'UUID',
    insertText: 'UUID("${1}")',
    detail: 'UUID value',
    documentation:
      'Creates a UUID (Binary subtype 4). Pass a UUID string like "550e8400-e29b-41d4-a716-446655440000".',
    filterText: 'UUID'
  },
  {
    label: 'BinData',
    insertText: 'BinData(${1:0}, "${2}")',
    detail: 'Binary data',
    documentation:
      'Creates a Binary value. First argument is subtype (0=generic, 3=UUID old, 4=UUID, 5=MD5), second is base64 data.',
    filterText: 'BinData'
  },
  {
    label: 'Timestamp',
    insertText: 'Timestamp(${1:0}, ${2:0})',
    detail: 'BSON Timestamp',
    documentation:
      'Creates a BSON Timestamp. First argument is seconds since epoch, second is ordinal.',
    filterText: 'Timestamp'
  },
  {
    label: 'RegExp',
    insertText: 'RegExp("${1:pattern}", "${2:flags}")',
    detail: 'Regular expression',
    documentation:
      'Creates a regular expression. Flags: i (case-insensitive), m (multiline), s (dotAll), x (extended).',
    filterText: 'RegExp'
  },
  {
    label: 'MaxKey',
    insertText: 'MaxKey()',
    detail: 'BSON MaxKey',
    documentation:
      'Compares greater than all other BSON types. Used for sharding and index bounds.',
    filterText: 'MaxKey'
  },
  {
    label: 'MinKey',
    insertText: 'MinKey()',
    detail: 'BSON MinKey',
    documentation: 'Compares less than all other BSON types. Used for sharding and index bounds.',
    filterText: 'MinKey'
  },
  {
    label: 'DBRef',
    insertText: 'DBRef("${1:collection}", ObjectId("${2}"))',
    detail: 'Database reference',
    documentation:
      'Creates a manual reference to a document in another collection. Rarely used in modern MongoDB.',
    filterText: 'DBRef'
  }
];
