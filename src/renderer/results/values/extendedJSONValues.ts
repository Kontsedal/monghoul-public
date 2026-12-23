/**
 * The pure half of `extendedJSONDisplay.tsx`: the Extended JSON type map and four questions about a
 * MongoDB value (its type, whether it expands, its raw text, a one-line document preview). Separate
 * because a controller may not import a view module, and `tableView.helpers.ts`, `treeView.controller.ts` and
 * `searchUtils.ts` need these without the React parts. `extendedJSONDisplay.tsx` re-exports
 * everything here.
 */

import { formatDateAbsolute } from '@renderer/utils/dateDisplayText';
import { isExtendedJSONType } from './extendedJSON';

export { isExtendedJSONType };

const EXT_JSON_TYPE_MAP: Record<string, string> = {
  $oid: 'ObjectId',
  $date: 'Date',
  $numberLong: 'Long',
  $numberDecimal: 'Decimal128',
  $numberInt: 'Int32',
  $numberDouble: 'Double',
  $binary: 'Binary',
  $timestamp: 'Timestamp',
  $regex: 'RegExp',
  // Extended JSON v2's spelling, and the only one a real result carries: the sidecar
  // serializes with `EJSON.serialize(…, { relaxed: true })`, which writes a BSON regex as
  // `{$regularExpression: {pattern, options}}`. Without this a regex field would report its type
  // as `Object` and its raw text as `[object Object]`.
  $regularExpression: 'RegExp',
  $minKey: 'MinKey',
  $maxKey: 'MaxKey',
  $code: 'Code',
  $symbol: 'Symbol',
  $ref: 'DBRef',
  $undefined: 'Undefined'
};

export const getExtendedJSONType = (obj: Record<string, unknown>): string | null => {
  if (!isExtendedJSONType(obj)) return null;
  const key = Object.keys(obj)[0];
  if (!key) return null;
  return EXT_JSON_TYPE_MAP[key] || null;
};

export const getTypeName = (value: unknown): string => {
  if (value === null) return 'Null';
  if (value === undefined) return 'Undefined';

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const extJSONType = getExtendedJSONType(value as Record<string, unknown>);
    if (extJSONType) return extJSONType;
  }

  if (Array.isArray(value)) return 'Array';
  if (typeof value === 'object') return 'Object';
  if (typeof value === 'string') return 'String';
  if (typeof value === 'number') return 'Number';
  if (typeof value === 'boolean') return 'Boolean';
  return 'Unknown';
};

// Check if value is expandable (object or array, but not an Extended JSON leaf)
export const isExpandable = (value: unknown): boolean => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) return false;
  }
  return Array.isArray(value) || (typeof value === 'object' && value !== null);
};

/** Normalize a `$date` payload to something the date formatters accept. */
export const dateInput = (val: unknown): Date | string | number | null => {
  if (typeof val === 'string' || typeof val === 'number') return val;
  if (val && typeof val === 'object' && '$numberLong' in val) {
    return Number((val as { $numberLong: string }).$numberLong);
  }
  return null;
};

export const resolveDateAbsolute = (val: unknown): string => {
  const input = dateInput(val);
  return input === null ? String(val) : formatDateAbsolute(input);
};

export const getRawValue = (value: unknown): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      const extValue = value as Record<string, unknown>;
      const key = Object.keys(extValue)[0]!;
      const val = extValue[key];

      switch (key) {
        case '$date':
          return resolveDateAbsolute(val);
        case '$regex': {
          const pattern = typeof val === 'string' ? val : String(val);
          return `/${pattern}/`;
        }
        case '$regularExpression': {
          const rx = val as { pattern?: string; options?: string };
          return `/${rx.pattern ?? ''}/${rx.options ?? ''}`;
        }
        case '$binary':
          return '[Binary]';
        case '$timestamp': {
          const tsVal = val as { t?: number; i?: number };
          return `Timestamp(${tsVal.t}, ${tsVal.i})`;
        }
        case '$minKey':
          return 'MinKey';
        case '$maxKey':
          return 'MaxKey';
        case '$code':
          return '[Code]';
        case '$ref':
          return '[DBRef]';
        default:
          return String(val ?? '');
      }
    }
  }

  if (Array.isArray(value) || typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }

  return String(value);
};
