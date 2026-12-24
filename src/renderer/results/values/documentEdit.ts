/**
 * Pure helpers for the ResultViewer's inline field editor (no hook; the live edit machine is on
 * `resultViewer.controller.ts`). Exported because `editInputs.tsx` and `resultViewer.view.types.ts`
 * import them; `getEditType` and `EditInfo` serve the controller. `documentEdit.client.test.ts` covers
 * these; the machine is pinned in `resultViewer.controller.client.test.ts`.
 */
// Relative, not `@renderer`: the server typecheck follows the staged apply's integration test
// into this file through `mongoEditDraft.ts`, and it has no `@renderer` path.
import { isExtendedJSONType } from './extendedJSON';

export type EditableType =
  'string' | 'int32' | 'long' | 'double' | 'decimal128' | 'boolean' | 'null' | 'date' | 'objectId';

export const TYPE_LABELS: Record<EditableType, string> = {
  string: 'String',
  int32: 'Int32',
  long: 'Long',
  double: 'Double',
  decimal128: 'Decimal128',
  boolean: 'Boolean',
  null: 'Null',
  date: 'Date',
  objectId: 'ObjectId'
};

export const TYPE_CATEGORIES = {
  basic: ['string', 'boolean', 'null'] as EditableType[],
  numeric: ['int32', 'long', 'double', 'decimal128'] as EditableType[],
  datetime: ['date'] as EditableType[],
  mongo: ['objectId'] as EditableType[]
};

export interface EditingState {
  path: string;
  value: unknown;
  /**
   * The value the editor opened with: a click away closes an edit that still holds it, and keeps
   * one that changed.
   */
  originalValue?: unknown;
  originalType: EditableType;
  currentType: EditableType;
  /** A value refusal (a bad number or date): Save is off until the value changes. */
  error?: string;
  /**
   * The server refused the last write: the reason shows under the
   * field, and Save tries again with the same value.
   */
  writeError?: string;
  /**
   * The field is a text box: the user grew it (Alt+Enter, a paste of several lines). It is part of
   * the edit, so a fullscreen toggle that draws the view again keeps it.
   */
  expanded?: boolean;
}

export const getEditType = (value: unknown): EditableType => {
  if (value === null) return 'null';

  // Handle Extended JSON format
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      const extValue = value as Record<string, unknown>;
      const key = Object.keys(extValue)[0];

      switch (key) {
        case '$oid':
          return 'objectId';
        case '$date':
          return 'date';
        case '$numberLong':
          return 'long';
        case '$numberDecimal':
          return 'decimal128';
        case '$numberInt':
          return 'int32';
        case '$numberDouble':
          return 'double';
        case '$undefined':
          return 'null';
        default:
          return 'string';
      }
    }
  }

  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'int32' : 'double';
  }
  if (value instanceof Date) return 'date';
  return 'string';
};

export const isNumericType = (type: EditableType): boolean => {
  return ['int32', 'long', 'double', 'decimal128'].includes(type);
};

export const convertToType = (
  value: unknown,
  targetType: EditableType
): { value: unknown; error?: string } => {
  const strValue = String(value ?? '');

  switch (targetType) {
    case 'string':
      return { value: strValue };

    case 'int32': {
      if (strValue === '' || strValue === null) {
        return { value: 0 };
      }
      const num = Number.parseInt(strValue, 10);
      if (Number.isNaN(num)) {
        return { value: null, error: 'Must be a valid integer' };
      }
      if (num > 2147483647 || num < -2147483648) {
        return { value: null, error: 'Value out of Int32 range' };
      }
      return { value: num };
    }

    case 'long': {
      if (strValue === '' || strValue === null) {
        return { value: 0 };
      }
      // Check if it's a valid integer string (Long can be larger than JS number)
      if (!/^-?\d+$/.test(strValue.trim())) {
        return { value: null, error: 'Must be a valid integer' };
      }
      const num = Number.parseInt(strValue, 10);
      if (Number.isNaN(num)) {
        return { value: null, error: 'Must be a valid integer' };
      }
      return { value: strValue.trim() }; // Return as string for precision
    }

    case 'double': {
      if (strValue === '' || strValue === null) {
        return { value: 0 };
      }
      const num = Number.parseFloat(strValue);
      if (Number.isNaN(num)) {
        return { value: null, error: 'Must be a valid number' };
      }
      return { value: num };
    }

    case 'decimal128': {
      if (strValue === '' || strValue === null) {
        return { value: '0' };
      }
      // Validate decimal format
      if (!/^-?\d*\.?\d+([eE][+-]?\d+)?$/.test(strValue.trim())) {
        return { value: null, error: 'Must be a valid decimal number' };
      }
      return { value: strValue.trim() }; // Return as string for precision
    }

    case 'boolean': {
      const lower = strValue.toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 'yes') {
        return { value: true };
      }
      if (lower === 'false' || lower === '0' || lower === 'no' || lower === '') {
        return { value: false };
      }
      return { value: Boolean(value) };
    }

    case 'null':
      return { value: null };

    case 'date': {
      if (!strValue) {
        return { value: null, error: 'Date is required' };
      }
      const date = new Date(strValue);
      if (Number.isNaN(date.getTime())) {
        return { value: null, error: 'Invalid date format' };
      }
      return { value: date.toISOString() };
    }

    case 'objectId': {
      const trimmed = strValue.trim();
      if (!trimmed) {
        return { value: null, error: 'ObjectId is required' };
      }
      // ObjectId must be exactly 24 hex characters
      if (!/^[0-9a-fA-F]{24}$/.test(trimmed)) {
        return {
          value: null,
          error: 'Invalid ObjectId format (must be 24 hex characters)'
        };
      }
      return { value: trimmed.toLowerCase() }; // Normalize to lowercase
    }

    default:
      return { value: strValue };
  }
};

export const validateValue = (value: unknown, type: EditableType): string | null => {
  const strValue = String(value ?? '');

  switch (type) {
    case 'int32': {
      if (strValue === '') return null;
      const num = Number.parseInt(strValue, 10);
      if (Number.isNaN(num) || !/^-?\d+$/.test(strValue.trim())) {
        return 'Must be a valid integer';
      }
      if (num > 2147483647 || num < -2147483648) {
        return 'Value out of Int32 range (±2.1 billion)';
      }
      return null;
    }

    case 'long': {
      if (strValue === '') return null;
      if (!/^-?\d+$/.test(strValue.trim())) {
        return 'Must be a valid integer';
      }
      return null;
    }

    case 'double': {
      if (strValue === '') return null;
      if (Number.isNaN(Number.parseFloat(strValue))) {
        return 'Must be a valid number';
      }
      return null;
    }

    case 'decimal128': {
      if (strValue === '') return null;
      if (!/^-?\d*\.?\d+([eE][+-]?\d+)?$/.test(strValue.trim())) {
        return 'Must be a valid decimal number';
      }
      return null;
    }

    case 'date': {
      if (strValue && Number.isNaN(new Date(strValue).getTime())) {
        return 'Invalid date format (use ISO 8601)';
      }
      return null;
    }

    case 'objectId': {
      if (!strValue.trim()) {
        return 'ObjectId is required';
      }
      if (!/^[0-9a-fA-F]{24}$/.test(strValue.trim())) {
        return 'Invalid ObjectId format (must be 24 hex characters)';
      }
      return null;
    }

    default:
      return null;
  }
};

export const formatValueForInput = (value: unknown, type: EditableType): string => {
  if (value === null || value === undefined) {
    return type === 'null' ? 'null' : '';
  }

  if (type === 'date' && typeof value === 'string') {
    // Keep ISO 8601 format — the date picker handles visual convenience
    try {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        return date.toISOString();
      }
    } catch {
      // Fall through to default
    }
  }

  if (type === 'boolean') {
    return String(value);
  }

  if (type === 'objectId' && typeof value === 'string') {
    return value; // ObjectId is already a hex string
  }

  return String(value);
};

export const getPlaceholder = (type: EditableType): string => {
  switch (type) {
    case 'int32':
      return 'e.g. 42';
    case 'long':
      return 'e.g. 9223372036854775807';
    case 'double':
      return 'e.g. 3.14159';
    case 'decimal128':
      return 'e.g. 123.456789012345';
    case 'date':
      return 'e.g. 2024-01-15T10:30:00Z';
    case 'objectId':
      return 'e.g. 507f1f77bcf86cd799439011';
    case 'string':
      return 'Enter text...';
    default:
      return '';
  }
};

/** Immediate-save edit info, derived from an `EditingState` (see the controller). */
export interface EditInfo {
  /** The `_id` value the editor opened on, of any type. */
  documentId: unknown;
  fieldPath: string;
  newValue: unknown;
  valueType: EditableType;
}
