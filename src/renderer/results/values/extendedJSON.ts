/**
 * Objects of plain JSON whose one key starts with `$`: a SQL `json` value such as
 * `{"$ref": "#/definitions/x"}`. They are objects, not Extended
 * JSON types, so `isExtendedJSONType` answers false for them. A MongoDB value never enters the set.
 */
const plainJsonObjects = new WeakSet<object>();

/** Mark an object read from plain JSON text, so no viewer reads it as an Extended JSON type. */
export const markPlainJson = (obj: object): void => {
  plainJsonObjects.add(obj);
};

export const isExtendedJSONType = (obj: unknown): obj is Record<string, unknown> => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return false;
  }
  if (plainJsonObjects.has(obj)) return false;
  const keys = Object.keys(obj as Record<string, unknown>);
  return keys.length === 1 && (keys[0]?.startsWith('$') ?? false);
};

export const extractExtendedJSONValue = (obj: Record<string, unknown>): unknown => {
  if (!isExtendedJSONType(obj)) return obj;
  const key = Object.keys(obj)[0];
  if (!key) return obj;

  const value = obj[key];

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      return extractExtendedJSONValue(value as Record<string, unknown>);
    }
  }

  return value;
};

export const extractRawValue = (value: unknown): unknown => {
  if (value === undefined || value === null) return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      return extractExtendedJSONValue(value as Record<string, unknown>);
    }
  }
  return value;
};

export const extractNumericValue = (value: unknown): number | undefined => {
  const raw = extractRawValue(value);
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
};

export const extractStringValue = (value: unknown): string | undefined => {
  const raw = extractRawValue(value);
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (typeof raw === 'object') return undefined;
  return String(raw);
};

export const extractBooleanValue = (value: unknown): boolean => {
  const raw = extractRawValue(value);
  return Boolean(raw);
};

/** Convert a raw value + type back to Extended JSON format for display consistency */
export const toExtendedJSON = (value: unknown, valueType: string): unknown => {
  switch (valueType) {
    case 'int32':
      return { $numberInt: String(value ?? 0) };
    case 'long':
      return { $numberLong: String(value ?? 0) };
    case 'double':
      return { $numberDouble: String(value ?? 0) };
    case 'decimal128':
      return { $numberDecimal: String(value ?? 0) };
    case 'objectId':
      return { $oid: String(value ?? '') };
    case 'date':
      return { $date: String(value ?? '') };
    default:
      // string, boolean, null — store as raw values
      return value;
  }
};
