import { isExplainShape } from '@shared/providers/mongodb/explainShape';
import { isExtendedJSONType } from './extendedJSON';

export const ResultType = {
  DOCUMENTS_LIST: 'documents_list', // Array with _id fields
  OBJECTS_LIST: 'objects_list', // Array without _id (array of objects)
  PRIMITIVES_LIST: 'primitives_list', // Array of primitives [1, "2", false]
  DELETE_RESULT: 'delete_result', // { acknowledged, deletedCount }
  UPDATE_RESULT: 'update_result', // { acknowledged, matchedCount, modifiedCount }
  INSERT_ONE_RESULT: 'insert_one', // { acknowledged, insertedId }
  INSERT_MANY_RESULT: 'insert_many', // { acknowledged, insertedIds }
  COUNT_RESULT: 'count_result', // Single number
  EXPLAIN_RESULT: 'explain_result', // Has queryPlanner/executionStats
  PRIMITIVE: 'primitive', // String, boolean, null
  SINGLE_DOCUMENT: 'single_document', // Single object with _id
  SINGLE_OBJECT: 'single_object' // Single object without _id
} as const;
export type ResultType = (typeof ResultType)[keyof typeof ResultType];

export const ViewType = {
  TREE: 'tree',
  TABLE: 'table',
  RAW: 'raw',
  VISUAL: 'visual', // For explain plans, stats, operation results
  ADVANCED_EXPLAIN: 'advanced_explain', // Advanced visualization for explain plans
  CHART: 'chart' // For data visualization with charts
} as const;
export type ViewType = (typeof ViewType)[keyof typeof ViewType];

// View support per result type
export const SUPPORTED_VIEWS: Record<ResultType, ViewType[]> = {
  [ResultType.DOCUMENTS_LIST]: [ViewType.TABLE, ViewType.TREE, ViewType.RAW, ViewType.CHART],
  [ResultType.OBJECTS_LIST]: [ViewType.TABLE, ViewType.TREE, ViewType.RAW, ViewType.CHART],
  [ResultType.PRIMITIVES_LIST]: [ViewType.RAW],
  [ResultType.SINGLE_DOCUMENT]: [ViewType.TREE, ViewType.RAW],
  [ResultType.SINGLE_OBJECT]: [ViewType.TREE, ViewType.RAW],
  [ResultType.DELETE_RESULT]: [ViewType.VISUAL, ViewType.RAW],
  [ResultType.UPDATE_RESULT]: [ViewType.VISUAL, ViewType.RAW],
  [ResultType.INSERT_ONE_RESULT]: [ViewType.VISUAL, ViewType.RAW],
  [ResultType.INSERT_MANY_RESULT]: [ViewType.VISUAL, ViewType.RAW],
  [ResultType.COUNT_RESULT]: [ViewType.VISUAL, ViewType.RAW],
  [ResultType.EXPLAIN_RESULT]: [ViewType.ADVANCED_EXPLAIN, ViewType.RAW],
  [ResultType.PRIMITIVE]: [ViewType.VISUAL]
};

export const VIEW_LABELS: Record<ViewType, string> = {
  [ViewType.TREE]: 'Tree',
  [ViewType.TABLE]: 'Table',
  [ViewType.RAW]: 'JSON',
  [ViewType.VISUAL]: 'Result',
  [ViewType.ADVANCED_EXPLAIN]: 'Explain',
  [ViewType.CHART]: 'Chart'
};

// Does the object have an `_id`? The key is all that matters — an Extended JSON `{$oid}` is
// reached by `'_id' in obj` like any other value, so there is nothing to special-case.
const hasIdField = (obj: unknown): boolean => {
  if (!obj || typeof obj !== 'object') return false;
  return '_id' in obj;
};

const isDeleteResult = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    'acknowledged' in obj &&
    'deletedCount' in obj &&
    (typeof obj['deletedCount'] === 'number' || isSerializedNumber(obj['deletedCount'])) &&
    !('matchedCount' in obj) &&
    !('insertedId' in obj)
  );
};

const isUpdateResult = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    'acknowledged' in obj &&
    'matchedCount' in obj &&
    'modifiedCount' in obj &&
    (typeof obj['matchedCount'] === 'number' || isSerializedNumber(obj['matchedCount'])) &&
    (typeof obj['modifiedCount'] === 'number' || isSerializedNumber(obj['modifiedCount']))
  );
};

const isInsertOneResult = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return 'acknowledged' in obj && 'insertedId' in obj && !('insertedIds' in obj);
};

const isInsertManyResult = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    'acknowledged' in obj &&
    'insertedIds' in obj &&
    typeof obj['insertedIds'] === 'object' &&
    'insertedCount' in obj
  );
};

/** A MongoDB explain: the test the plan reader shares. */
const isExplainResult = (value: unknown): boolean => isExplainShape(value);

const isSerializedNumber = (value: unknown): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!isExtendedJSONType(value)) return false;
  const key = Object.keys(value as Record<string, unknown>)[0]!;
  return ['$numberLong', '$numberDecimal', '$numberInt', '$numberDouble'].includes(key);
};

const isSerializedPrimitive = (value: unknown): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!isExtendedJSONType(value)) return false;
  const key = Object.keys(value as Record<string, unknown>)[0]!;
  return ['$undefined'].includes(key);
};

export const detectResultType = (value: unknown): ResultType => {
  // Null/undefined
  if (value === null || value === undefined) {
    return ResultType.PRIMITIVE;
  }

  // Number (likely count result) - both plain and serialized
  if (typeof value === 'number' || isSerializedNumber(value)) {
    return ResultType.COUNT_RESULT;
  }

  // Primitive types - both plain and serialized
  if (typeof value === 'string' || typeof value === 'boolean' || isSerializedPrimitive(value)) {
    return ResultType.PRIMITIVE;
  }

  // Array handling
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return ResultType.OBJECTS_LIST;
    }

    // Check if array contains non-object items (primitives list)
    const hasNonObjectItems = value.some((item) => {
      if (item === null || item === undefined) return true;
      if (typeof item !== 'object') return true;
      // Extended JSON primitives are also considered primitives
      if (isExtendedJSONType(item)) {
        const key = Object.keys(item as Record<string, unknown>)[0];
        // ObjectId is considered an object, not a primitive
        return key !== '$oid';
      }
      return false;
    });

    // If any item is not a plain object, treat as primitives list
    const firstItem = value[0];
    const isFirstItemObject =
      firstItem !== null &&
      typeof firstItem === 'object' &&
      !Array.isArray(firstItem) &&
      !isExtendedJSONType(firstItem);

    if (!isFirstItemObject || hasNonObjectItems) {
      // Check if it's actually an array of objects without _id
      const allObjects = value.every(
        (item) =>
          item !== null &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          !isExtendedJSONType(item)
      );
      if (!allObjects) {
        return ResultType.PRIMITIVES_LIST;
      }
    }

    // Check if first item has _id (documents list)
    if (hasIdField(firstItem)) {
      return ResultType.DOCUMENTS_LIST;
    }

    return ResultType.OBJECTS_LIST;
  }

  // Object handling
  if (typeof value === 'object') {
    // Check for operation results first
    if (isDeleteResult(value)) {
      return ResultType.DELETE_RESULT;
    }

    if (isUpdateResult(value)) {
      return ResultType.UPDATE_RESULT;
    }

    if (isInsertOneResult(value)) {
      return ResultType.INSERT_ONE_RESULT;
    }

    if (isInsertManyResult(value)) {
      return ResultType.INSERT_MANY_RESULT;
    }

    if (isExplainResult(value)) {
      return ResultType.EXPLAIN_RESULT;
    }

    // Single document or object
    if (hasIdField(value)) {
      return ResultType.SINGLE_DOCUMENT;
    }

    return ResultType.SINGLE_OBJECT;
  }

  return ResultType.PRIMITIVE;
};

export const getDefaultView = (resultType: ResultType): ViewType => {
  const supportedViews = SUPPORTED_VIEWS[resultType];
  return supportedViews[0]!;
};

export const supportsEditing = (resultType: ResultType): boolean => {
  return resultType === ResultType.DOCUMENTS_LIST || resultType === ResultType.SINGLE_DOCUMENT;
};
