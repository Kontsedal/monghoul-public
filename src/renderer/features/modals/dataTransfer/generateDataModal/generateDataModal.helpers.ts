/**
 * The generate-data field tree's pure functions and constants. `createFieldNode` mints ids, so
 * `schemaToFieldNodes` must run in a caching `computed`, or each render orphans the expanded set.
 */
import { getSuggestedFakerMethods } from '@renderer/features/modals/dataTransfer/fakerMappings';
import type { FieldNode, FieldType, SchemaField } from '@shared/types';
import { nanoid } from 'nanoid';

export const PRIMITIVE_TYPES: FieldType[] = ['string', 'number', 'boolean', 'date', 'objectId'];
export const ALL_TYPES: FieldType[] = [
  'string',
  'number',
  'boolean',
  'date',
  'objectId',
  'object',
  'array'
];

export function createFieldNode(name: string, type: FieldType): FieldNode {
  const suggestions = getSuggestedFakerMethods(
    type === 'date' ? 'Date' : type === 'objectId' ? 'ObjectId' : type,
    name
  );
  const defaultSuggestion = suggestions[0];

  const node: FieldNode = {
    id: nanoid(),
    name,
    type,
    enabled: true,
    nullProbability: 0
  };

  if (PRIMITIVE_TYPES.includes(type)) {
    if (type === 'number') {
      node.valueConfig = {
        mode: 'range',
        numberRange: { min: 0, max: 100, decimals: 0 }
      };
    } else {
      node.valueConfig = {
        mode: 'faker',
        fakerCategory: defaultSuggestion?.category || 'lorem',
        fakerMethod: defaultSuggestion?.method || 'word'
      };
    }
  } else if (type === 'object') {
    node.children = [];
  } else if (type === 'array') {
    node.arrayConfig = {
      minLength: 1,
      maxLength: 5,
      elementType: 'string',
      elementValueConfig: {
        mode: 'faker',
        fakerCategory: 'lorem',
        fakerMethod: 'word'
      }
    };
  }

  return node;
}

/** The analyzer labels arrays by element types, as `array<double>`. */
const ARRAY_ELEMENTS = /^array<(.+)>$/;

/** GeoJSON geometry names, as they appear in the `type` field beside `coordinates`. */
const GEOJSON_TYPES = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'GeometryCollection'
]);

/** `[longitude, latitude]`, each with its own range; six decimals is about 10cm. */
function geoPointConfig(): NonNullable<FieldNode['arrayConfig']> {
  return {
    minLength: 2,
    maxLength: 2,
    elementType: 'number',
    elementValueConfig: { mode: 'range', numberRange: { min: -90, max: 90, decimals: 6 } },
    elementValueConfigByIndex: [
      { mode: 'range', numberRange: { min: -180, max: 180, decimals: 6 } },
      { mode: 'range', numberRange: { min: -90, max: 90, decimals: 6 } }
    ]
  };
}

/** An array of exactly one `inner`. What wraps a ring into a Polygon, or a Polygon into a Multi. */
function geoWrap(
  inner: NonNullable<FieldNode['arrayConfig']>
): NonNullable<FieldNode['arrayConfig']> {
  return { minLength: 1, maxLength: 1, elementType: 'array', nestedArrayConfig: inner };
}

/** Two positions - a LineString, and equally a MultiPoint. */
function geoLineConfig(): NonNullable<FieldNode['arrayConfig']> {
  return { minLength: 2, maxLength: 2, elementType: 'array', nestedArrayConfig: geoPointConfig() };
}

/**
 * A linear ring of three random vertices plus the repeat: a triangle cannot self-intersect.
 * Measured on a 2dsphere index: 3 vertices 60/60 accepted, 5 vertices 22/60.
 */
function geoRingConfig(): NonNullable<FieldNode['arrayConfig']> {
  return {
    minLength: 3,
    maxLength: 3,
    elementType: 'array',
    closeRing: true,
    nestedArrayConfig: geoPointConfig()
  };
}

/** The `coordinates` shape for each geometry, by the name in the sibling `type` field. */
const GEO_COORDINATE_CONFIG: Record<string, () => NonNullable<FieldNode['arrayConfig']>> = {
  Point: geoPointConfig,
  MultiPoint: geoLineConfig,
  LineString: geoLineConfig,
  MultiLineString: () => geoWrap(geoLineConfig()),
  Polygon: () => geoWrap(geoRingConfig()),
  MultiPolygon: () => geoWrap(geoWrap(geoRingConfig()))
};

/** Lower-cased, since BSON types arrive as constructor names and `typeof` results lower case. */
function toFieldType(typeName: string): FieldType {
  const name = typeName.toLowerCase();
  if (
    ['number', 'int', 'int32', 'int64', 'long', 'double', 'decimal', 'decimal128'].includes(name)
  ) {
    return 'number';
  }
  if (name === 'boolean' || name === 'bool') return 'boolean';
  if (name === 'date' || name === 'timestamp') return 'date';
  if (name === 'objectid') return 'objectId';
  if (name === 'object') return 'object';
  if (name === 'array' || name.startsWith('array<')) return 'array';
  return 'string';
}

/** The element type inside `array<...>`, or `null` when the label carries none. */
function arrayElementType(primaryType: string): FieldType | null {
  const inner = ARRAY_ELEMENTS.exec(primaryType)?.[1];
  if (!inner) return null;
  // The analyzer sorts the names and joins them with `|`. For a mixed array the first one wins,
  // which is arbitrary but deterministic; `null` is not something to generate a value as.
  const named = inner.split('|').filter((name) => name !== 'null' && name !== 'undefined');
  const first = named[0];
  return first ? toFieldType(first) : null;
}

/** Geo kind from a sibling `type` enum; `'unknown'` falls back to the element type. */
type GeoKind = keyof typeof GEO_COORDINATE_CONFIG | 'unknown';

function geoCoordinatesKind(field: SchemaField, siblings: SchemaField[]): GeoKind | null {
  if (field.name !== 'coordinates') return null;
  const typeField = siblings.find((sibling) => sibling.name === 'type');
  if (!typeField) return null;
  // With enum detection off there is nothing to match against, and a `type`/`coordinates` pair is
  // geometry enough to be worth the coordinate treatment.
  if (!typeField.enumValues) return 'unknown';

  const named = typeField.enumValues.filter((value) => GEOJSON_TYPES.has(value));
  if (named.length === 0) return null;
  const only = named.length === 1 ? named[0] : undefined;
  return only && only in GEO_COORDINATE_CONFIG ? (only as GeoKind) : 'unknown';
}

/** A schema as an editable field tree that honours unique indexes and 2dsphere pairs. */
export function schemaToFieldNodes(
  fields: SchemaField[],
  uniquePaths?: ReadonlySet<string>,
  pathPrefix = ''
): FieldNode[] {
  return fields
    .map((field) => {
      if (!field.name) return null;

      // The first name that is not `null`. The analyzer sorts types alphabetically and `null`
      // sorts before `number`, so without this a nullable number would arrive as the literal
      // `null` and be generated as a lorem word.
      const primaryType = field.types.find((t) => t !== 'null' && t !== 'undefined') ?? 'string';
      const nested = field.nested && field.nested.length > 0 ? field.nested : null;
      const type = toFieldType(primaryType);
      const path = pathPrefix ? `${pathPrefix}.${field.name}` : field.name;

      const node = createFieldNode(field.name, type);
      // `_id` comes off by default: Mongo generates it, and generating one
      // deliberately is the unusual case.
      node.enabled = field.name !== '_id';
      // `_id` is unique by definition and Mongo's to fill in, so flagging it would be noise.
      if (field.name !== '_id' && uniquePaths?.has(path)) node.unique = true;

      // If schema detected enum values, use list mode
      if (field.enumValues && field.enumValues.length > 0 && PRIMITIVE_TYPES.includes(type)) {
        node.valueConfig = {
          mode: 'list',
          valueList: field.enumValues
        };
      }

      if (type === 'object' && nested) {
        node.children = schemaToFieldNodes(nested, uniquePaths, path);
      } else if (type === 'array') {
        const elementType = arrayElementType(primaryType);
        if (nested && (elementType === 'object' || elementType === null)) {
          node.arrayConfig = {
            minLength: 1,
            maxLength: 5,
            elementType: 'object',
            elementChildren: schemaToFieldNodes(nested, uniquePaths, path)
          };
        } else if (elementType && elementType !== 'object') {
          // The element's value config is the one a hand-added field of that type would get, so
          // `array<double>` generates numbers and `array<date>` generates dates.
          node.arrayConfig = {
            minLength: 1,
            maxLength: 5,
            elementType,
            elementValueConfig: createFieldNode(field.name, elementType).valueConfig
          };
        }

        const geoKind = geoCoordinatesKind(field, fields);
        if (geoKind && geoKind !== 'unknown') {
          // The `type` field named the geometry, so the exact nesting is known: a Point is the
          // pair itself, a LineString is two pairs, a Polygon wraps a CLOSED ring, and the Multi
          // forms wrap one level more. This branch is what makes a Polygon or MultiPolygon
          // collection generable at all - see `geoRingConfig` for the measurements.
          node.arrayConfig = GEO_COORDINATE_CONFIG[geoKind]!();
        } else if (geoKind === 'unknown') {
          // Geometry, but nothing said which. Fall back to the analyzer's element type: numbers
          // mean a Point, and anything nested is treated as a LineString. A Polygon that lands
          // here is still generated as an open two-position ring and still refused by Mongo - the
          // fix for that is enum detection on the `type` field, not a guess made here.
          if (node.arrayConfig?.elementType === 'number') {
            node.arrayConfig = geoPointConfig();
          } else if (node.arrayConfig?.elementType === 'array') {
            node.arrayConfig = geoLineConfig();
          }
        }
      }

      return node;
    })
    .filter((n): n is FieldNode => n !== null);
}

/**
 * Rebuild only the branch to `targetId`, returning untouched arrays so other rows keep identity.
 */
export function updateFieldsRecursive(
  fields: FieldNode[],
  targetId: string,
  updater: (node: FieldNode) => FieldNode
): FieldNode[] {
  let changed = false;
  const next = fields.map((field) => {
    const updated = updateFieldNode(field, targetId, updater);
    if (updated !== field) changed = true;
    return updated;
  });
  return changed ? next : fields;
}

/** One node: itself if the target is not in it, a rebuilt copy if it is. */
function updateFieldNode(
  field: FieldNode,
  targetId: string,
  updater: (node: FieldNode) => FieldNode
): FieldNode {
  if (field.id === targetId) {
    return updater(field);
  }

  if (field.children) {
    const updatedChildren = updateFieldsRecursive(field.children, targetId, updater);
    if (updatedChildren !== field.children) {
      return { ...field, children: updatedChildren };
    }
  }

  if (field.arrayConfig?.elementChildren) {
    const updatedElementChildren = updateFieldsRecursive(
      field.arrayConfig.elementChildren,
      targetId,
      updater
    );
    if (updatedElementChildren !== field.arrayConfig.elementChildren) {
      return {
        ...field,
        arrayConfig: { ...field.arrayConfig, elementChildren: updatedElementChildren }
      };
    }
  }

  return field;
}

export function deleteFieldRecursive(fields: FieldNode[], targetId: string): FieldNode[] {
  return fields
    .filter((field) => field.id !== targetId)
    .map((field) => {
      if (field.children) {
        return { ...field, children: deleteFieldRecursive(field.children, targetId) };
      }
      if (field.arrayConfig?.elementChildren) {
        return {
          ...field,
          arrayConfig: {
            ...field.arrayConfig,
            elementChildren: deleteFieldRecursive(field.arrayConfig.elementChildren, targetId)
          }
        };
      }
      return field;
    });
}

/** Counts enabled fields at every depth — what the header's "N fields enabled" shows. */
export function countEnabledFields(fields: FieldNode[]): number {
  let count = 0;
  for (const field of fields) {
    if (field.enabled) count++;
    if (field.children) count += countEnabledFields(field.children);
    if (field.arrayConfig?.elementChildren) {
      count += countEnabledFields(field.arrayConfig.elementChildren);
    }
  }
  return count;
}
