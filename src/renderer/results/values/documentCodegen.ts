import { collectionCall } from '@shared/codeLiterals';
import { type ExactMarks, exactMarksOf, markStillHolds } from './exactTypeIndex';
import { expandPathSegments } from './pathUtils';

const isExtendedJSONType = (obj: unknown): obj is Record<string, unknown> => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return false;
  }
  const keys = Object.keys(obj as Record<string, unknown>);
  // Extended JSON types have exactly one key starting with $
  return keys.length === 1 && (keys[0]?.startsWith('$') ?? false);
};

const extractExtendedJSONValue = (obj: Record<string, unknown>): unknown => {
  if (!isExtendedJSONType(obj)) return obj;
  const key = Object.keys(obj)[0];
  if (!key) return obj;

  const value = obj[key];

  // Handle nested Extended JSON (e.g., $date with $numberLong)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      return extractExtendedJSONValue(value as Record<string, unknown>);
    }
  }

  return value;
};

/** One value as a sandbox expression (`ObjectId(…)` and so on); also used for filters. */
export const serializeValue = (
  value: unknown,
  indent = 2,
  marks?: ExactMarks,
  path: (string | number)[] = []
): string => {
  // The stored exact type, while the value is still the one shown.
  const mark = marks && path.length > 0 ? marks(path) : undefined;
  if (mark && markStillHolds(mark, value)) {
    switch (mark.type) {
      case 'double':
        return `Double(${String(value)})`;
      case 'negZero':
        return 'Double(-0)';
      case 'long':
        return `Long(${JSON.stringify(String(mark.value))})`;
      case 'literalKey':
        // A sub-document whose one key starts with `$`, not an Extended JSON wrapper.
        return serializeObject(value as Record<string, unknown>, indent, marks, path);
    }
  }
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  // Handle Extended JSON format
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value)) {
      const extValue = value as Record<string, unknown>;
      const key = Object.keys(extValue)[0]!;
      const val = extValue[key];

      switch (key) {
        case '$oid':
          return `ObjectId(${JSON.stringify(String(val))})`;
        case '$date': {
          // Handle both string and nested $numberLong formats
          let dateStr: string;
          if (typeof val === 'string') {
            dateStr = val;
          } else if (val && typeof val === 'object' && '$numberLong' in val) {
            const millis = Number((val as { $numberLong: string }).$numberLong);
            dateStr = new Date(millis).toISOString();
          } else {
            dateStr = String(val);
          }
          return `new Date(${JSON.stringify(String(dateStr))})`;
        }
        case '$numberLong':
          return `Long(${JSON.stringify(String(val))})`;
        case '$numberDecimal':
          return `Decimal128(${JSON.stringify(String(val))})`;
        case '$numberInt':
          return `Int32(${Number(val)})`;
        case '$numberDouble':
          return `Double(${Number(val)})`;
        case '$binary': {
          // `BinData`: the sandbox has no `Binary`, and the subtype tells a UUID from a blob.
          const binaryVal = val as { base64?: string; subType?: string } | string;
          const base64 = typeof binaryVal === 'string' ? binaryVal : binaryVal.base64 || '';
          const subType =
            typeof binaryVal === 'string' ? 0 : Number.parseInt(binaryVal.subType ?? '00', 16);
          return `BinData(${Number.isNaN(subType) ? 0 : subType}, ${JSON.stringify(String(base64))})`;
        }
        case '$regex': {
          const regexVal = val as { $regex?: string; $options?: string };
          const pattern = regexVal.$regex || String(regexVal);
          const options = regexVal.$options || '';
          return `/${pattern}/${options}`;
        }
        case '$regularExpression': {
          // Relaxed Extended JSON v2's regex form.
          const regexVal = val as { pattern?: string; options?: string };
          return `/${regexVal.pattern ?? ''}/${regexVal.options ?? ''}`;
        }
        case '$timestamp': {
          const tsVal = val as { t?: number; i?: number };
          return `Timestamp({ t: ${Number(tsVal.t)}, i: ${Number(tsVal.i)} })`;
        }
        case '$minKey':
          return 'MinKey()';
        case '$maxKey':
          return 'MaxKey()';
        case '$code':
          // Function bodies hold quotes and newlines.
          return `Code(${JSON.stringify(String(val))})`;
        case '$symbol':
          return `Symbol(${JSON.stringify(String(val))})`;
        case '$ref': {
          const dbrefVal = val as { $ref?: string; $id?: unknown } | string;
          if (typeof dbrefVal === 'string') {
            return `DBRef(${JSON.stringify(String(dbrefVal))})`;
          }
          const ref = dbrefVal.$ref || '';
          const id = serializeValue(dbrefVal.$id, indent);
          return `DBRef(${JSON.stringify(String(ref))}, ${id})`;
        }
        case '$undefined':
          return 'undefined';
        default:
          return JSON.stringify(val);
      }
    }
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((v, index) => serializeValue(v, indent + 2, marks, [...path, index]));
    const padding = ' '.repeat(indent);
    return `[\n${padding}  ${items.join(`,\n${padding}  `)}\n${padding}]`;
  }

  if (typeof value === 'object') {
    return serializeObject(value as Record<string, unknown>, indent, marks, path);
  }

  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return String(value);

  return JSON.stringify(value);
};

/** BSON value wrappers; `$regex` is an operator in a filter. */
const BSON_WRAPPERS = new Set([
  '$oid',
  '$date',
  '$numberLong',
  '$numberDecimal',
  '$numberInt',
  '$numberDouble',
  '$binary',
  '$regularExpression',
  '$timestamp',
  '$minKey',
  '$maxKey',
  '$symbol',
  '$undefined'
]);

/** A BSON value as its sandbox constructor, or undefined; for the explain plan's conditions. */
export function bsonWrapperCode(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const key = keys[0];
  if (keys.length !== 1 || key === undefined || !BSON_WRAPPERS.has(key)) return undefined;
  return serializeValue(value);
}

/**
 * Each field with its marked exact type; `omitUndefined` keeps a stored undefined out of `$set`.
 */
function serializeObject(
  value: Record<string, unknown>,
  indent: number,
  marks?: ExactMarks,
  path: (string | number)[] = [],
  omitUndefined = false
): string {
  const entries = Object.entries(value).filter(
    ([k, v]) => !(omitUndefined && v === null && marks?.([...path, k])?.type === 'undefined')
  );
  if (entries.length === 0) return '{}';
  const padding = ' '.repeat(indent);
  const fields = entries.map(([k, v]) => {
    const key = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
    return `${key}: ${serializeValue(v, indent + 2, marks, [...path, k])}`;
  });
  return `{\n${padding}  ${fields.join(`,\n${padding}  `)}\n${padding}}`;
}

/** `marks` reads exact types from the document the result holds. */
export const serializeDocumentForCode = (
  doc: Record<string, unknown>,
  marks?: ExactMarks
): string =>
  // A tagged Extended JSON value (a filter-by-value of an ObjectId) is a constructor.
  isExtendedJSONType(doc) && !marks ? serializeValue(doc) : serializeObject(doc, 2, marks);

export const getDocumentFilter = (doc: Record<string, unknown>): string => {
  const id = doc['_id'];
  // `0`, `''` and `false` are valid `_id` values.
  if (id === undefined || id === null) return '{ /* no _id found */ }';

  // Handle Extended JSON format
  if (typeof id === 'object' && !Array.isArray(id)) {
    if (isExtendedJSONType(id) && '$oid' in id) {
      const oidValue = extractExtendedJSONValue(id as Record<string, unknown>);
      return `{ _id: ObjectId(${JSON.stringify(String(oidValue))}) }`;
    }
    // Through the serializer, since raw Extended JSON is an unknown operator to MongoDB.
    return `{ _id: ${serializeValue(id)} }`;
  }

  // A JSON literal, so a crafted `_id` cannot break out of the string.
  if (typeof id === 'string') {
    return `{ _id: ${JSON.stringify(id)} }`;
  }

  return `{ _id: ${JSON.stringify(id)} }`;
};

export const generateUpdateCode = (
  collectionName: string,
  doc: Record<string, unknown>
): string => {
  const filter = getDocumentFilter(doc);

  // Undefined fields stay out: the driver cannot write BSON undefined.
  const updateDoc = { ...doc };
  delete updateDoc['_id'];

  const serialized = serializeObject(updateDoc, 2, exactMarksOf(doc), [], true);

  return `${collectionCall(collectionName)}
  .updateOne(
    ${filter},
    { $set: ${serialized} }
  )`;
};

/** `{}` would match every document, so a document without `_id` is refused. */
const deleteFilter = (doc: Record<string, unknown>): string => {
  if (doc['_id'] === undefined || doc['_id'] === null) {
    throw new Error('A document to delete has no _id');
  }
  return getDocumentFilter(doc);
};

export const generateDeleteCode = (
  collectionName: string,
  doc: Record<string, unknown>
): string => {
  const filter = deleteFilter(doc);

  return `${collectionCall(collectionName)}
  .deleteOne(${filter})`;
};

export const generateBulkDeleteCode = (
  collectionName: string,
  docs: Record<string, unknown>[]
): string => {
  const filters = docs.map(deleteFilter);
  const filterList = filters.join(',\n    ');

  return `${collectionCall(collectionName)}
  .deleteMany({
    $or: [
      ${filterList}
    ]
  })`;
};

/** Serialize a typed value for use in generated MongoDB code */
export const serializeTypedValue = (value: unknown, valueType?: string): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  switch (valueType) {
    case 'int32':
      return `Int32(${String(value)})`;
    case 'long':
      return `Long(${JSON.stringify(String(value))})`;
    case 'double':
      // String(-0) is "0": an inline edit of -0 keeps its sign.
      return Object.is(value, -0) || value === '-0' ? 'Double(-0)' : `Double(${String(value)})`;
    case 'decimal128':
      return `Decimal128(${JSON.stringify(String(value))})`;
    case 'objectId':
      return `ObjectId(${JSON.stringify(String(value))})`;
    case 'date':
      return `new Date(${JSON.stringify(String(value))})`;
    case 'boolean':
      return String(value);
    case 'null':
      return 'null';
    default:
      // string or unknown — use JSON.stringify for proper escaping
      return typeof value === 'string' ? JSON.stringify(value) : String(value);
  }
};

/** `documentId` is the opened `_id`; a 24-hex string stays a string. */
export const generateFieldUpdateCode = (
  collectionName: string,
  documentId: unknown,
  fieldPath: string,
  value: unknown,
  valueType?: string
): string => {
  const filter = getDocumentFilter({ _id: documentId });
  const serializedValue = serializeTypedValue(value, valueType);

  // Convert JS bracket notation (arr[0].field) to MongoDB dot notation (arr.0.field)
  const mongoPath = fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');
  return `${collectionCall(collectionName)}.updateOne(${filter}, { $set: { ${JSON.stringify(mongoPath)}: ${serializedValue} } })`;
};

export const generateFieldEditCode = (
  collectionName: string,
  document: Record<string, unknown>,
  fieldPath: string,
  fieldValue: unknown
): string => {
  const filter = getDocumentFilter(document);
  // The field's exact types, read from the document the result holds.
  const segments = expandPathSegments(fieldPath);
  // Rooted at the parent, so the field's own mark is read too.
  const parentMarks = exactMarksOf(document, segments.slice(0, -1));
  const field = segments.at(-1);
  const isObject =
    typeof fieldValue === 'object' && fieldValue !== null && !Array.isArray(fieldValue);
  const serialized =
    isObject && field !== undefined
      ? serializeValue(fieldValue, 2, parentMarks, [field])
      : serializeDocumentForCode({ _value: fieldValue });
  // For arrays, serialize directly; for objects, use the serialized output
  const valueCode = Array.isArray(fieldValue)
    ? `[${(fieldValue as unknown[])
        .map((item, index) =>
          field === undefined
            ? serializeValue(item, 2)
            : serializeValue(item, 2, parentMarks, [field, index])
        )
        .join(', ')}]`
    : serialized;

  // Convert JS bracket notation (arr[0].field) to MongoDB dot notation (arr.0.field)
  const mongoPath = fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');
  return `${collectionCall(collectionName)}.updateOne(\n  ${filter},\n  { $set: { ${JSON.stringify(mongoPath)}: ${valueCode} } }\n)`;
};

export const generateFilterByValueCode = (
  collectionName: string,
  fieldPath: string,
  value: unknown
): string => {
  // Convert JS bracket notation (arr[0].field) to MongoDB dot notation (arr.0.field)
  const mongoPath = fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');

  // "Missing", since `{ field: undefined }` would match NULL instead.
  if (value === undefined) {
    return `${collectionCall(collectionName)}\n.find({ ${JSON.stringify(mongoPath)}: { $exists: false } })\n.limit(100)`;
  }

  let serializedValue: string;
  if (value === null) {
    serializedValue = 'null';
  } else if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isExtendedJSONType(value)
  ) {
    serializedValue = serializeDocumentForCode(value as Record<string, unknown>);
  } else if (typeof value === 'string') {
    serializedValue = JSON.stringify(value);
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    serializedValue = String(value);
  } else if (typeof value === 'object') {
    serializedValue = JSON.stringify(value);
  } else {
    serializedValue = JSON.stringify(value);
  }

  return `${collectionCall(collectionName)}\n.find({ ${JSON.stringify(mongoPath)}: ${serializedValue} })\n.limit(100)`;
};

export const generateUnsetFieldCode = (
  collectionName: string,
  document: Record<string, unknown>,
  fieldPath: string
): string => {
  const filter = getDocumentFilter(document);
  // Convert JS bracket notation (arr[0].field) to MongoDB dot notation (arr.0.field)
  const mongoPath = fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');
  return `${collectionCall(collectionName)}.updateOne(${filter}, { $unset: { ${JSON.stringify(mongoPath)}: "" } })`;
};

export const generateUnsetFieldAllCode = (collectionName: string, fieldPath: string): string => {
  // Convert JS bracket notation (arr[0].field) to MongoDB dot notation (arr.0.field)
  const mongoPath = fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');
  return `${collectionCall(collectionName)}.updateMany({}, { $unset: { ${JSON.stringify(mongoPath)}: "" } })`;
};

export const generateCloneDocumentCode = (
  collectionName: string,
  document: Record<string, unknown>
): string => {
  // Remove _id before serializing — more reliable than regex stripping
  const { _id, ...rest } = document;
  const serialized = serializeDocumentForCode(
    rest as Record<string, unknown>,
    exactMarksOf(document)
  );
  return `${collectionCall(collectionName)}\n  .insertOne(${serialized})`;
};

export const generateInsertCode = (
  collectionName: string,
  doc?: Record<string, unknown>
): string => {
  if (doc) {
    // Delete, since an undefined assignment would print `_id: undefined`.
    const { _id, ...insertDoc } = doc;

    const serialized = serializeDocumentForCode(insertDoc, exactMarksOf(doc));

    return `${collectionCall(collectionName)}
  .insertOne(${serialized})`;
  }

  return `${collectionCall(collectionName)}
  .insertOne({
    // Add your document fields here
  })`;
};
