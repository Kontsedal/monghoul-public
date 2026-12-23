import {
  BSON_TYPES,
  CHANGE_STREAM_BEFORE_CHANGE,
  CHANGE_STREAM_FULL_DOCUMENT,
  COLLATION_LOCALES,
  CONVERT_BINDATA_FORMATS,
  CURRENT_DATE_TYPES,
  DATE_FORMAT_SPECIFIERS,
  DATE_UNITS,
  DENSIFY_BOUNDS,
  FILL_METHODS,
  FUSION_COMBINATION_METHODS,
  GEOJSON_TYPES,
  GRANULARITY_VALUES,
  JSON_SCHEMA_TYPES,
  JSON_TYPES,
  MERGE_WHEN_MATCHED,
  MERGE_WHEN_NOT_MATCHED,
  META_VALUES,
  NORMALIZATION_VALUES,
  PERCENTILE_METHODS,
  QUERY_STATS_ALGORITHMS,
  READ_CONCERN_LEVELS,
  SEARCH_COUNT_TYPES,
  SEARCH_FACET_TYPES,
  SEARCH_GEO_POINT_TYPE,
  SEARCH_GEO_RELATION,
  SEARCH_GEO_SHAPE_TYPES,
  SEARCH_GEO_WITHIN_TYPES,
  SEARCH_MATCH_CRITERIA,
  SEARCH_SORT_NO_DATA,
  SEARCH_SPAN_TO_RETURN,
  SEARCH_TOKEN_ORDER,
  type StringValueSuggestion,
  TIMESERIES_GRANULARITY,
  TIMEZONE_VALUES,
  WINDOW_BOUNDS
} from '../mongoSnippets';
import { ENUM_PROPAGATING_OPERATORS } from '../parse/astWalkers';
import { detectPropertyKey } from './completionHelpers';

/**
 * The closed string sets legal at `"<key>": "|"`, for both providers. Each rule names its owners
 * (an operator or an unusual container key); the nearest owner in the key chain wins.
 * `operatorSchemas.client.test.ts` checks the operator owners.
 */
export interface StringValueContext {
  items: StringValueSuggestion[];
  /** Prefixes each suggestion's detail, so the list says what set it came from. */
  label: string;
}

interface StringValueRule extends StringValueContext {
  key: string;
  /**
   * Names that must appear in the enclosing key chain. Empty only when the KEY is itself the
   * operator, which is its own scope.
   */
  owners: readonly string[];
}

/** Day names, for the `startOfWeek` option of `$dateDiff` and `$dateTrunc`. */
const START_OF_WEEK: StringValueSuggestion[] = [
  { value: 'monday', detail: 'ISO default' },
  { value: 'sunday', detail: 'US convention' },
  { value: 'tuesday', detail: 'Tuesday' },
  { value: 'wednesday', detail: 'Wednesday' },
  { value: 'thursday', detail: 'Thursday' },
  { value: 'friday', detail: 'Friday' },
  { value: 'saturday', detail: 'Saturday' }
];

/** Owners of a date `unit`; `range` and `window` are too common to own it. */
const DATE_UNIT_OWNERS = [
  '$dateAdd',
  '$dateSubtract',
  '$dateDiff',
  '$dateTrunc',
  '$derivative',
  '$integral',
  '$densify',
  '$setWindowFields'
];

/**
 * Date operators taking `timezone`, listed by hand: the thirteen date-part operators have no schema
 * entry.
 */
const TIMEZONE_OWNERS = [
  '$dateToString',
  '$dateFromString',
  '$dateToParts',
  '$dateFromParts',
  '$dateAdd',
  '$dateSubtract',
  '$dateDiff',
  '$dateTrunc',
  '$hour',
  '$minute',
  '$second',
  '$millisecond',
  '$dayOfWeek',
  '$dayOfMonth',
  '$dayOfYear',
  '$week',
  '$month',
  '$year',
  '$isoWeek',
  '$isoDayOfWeek',
  '$isoWeekYear'
];

/** Both Search stages take the same clauses, so every clause value set belongs to both. */
const SEARCH_STAGES = ['$search', '$searchMeta'];

const RULES: readonly StringValueRule[] = [
  // `$currentDate`'s `$type` is a different closed set from the query operator of the same
  // spelling, and an OWNED rule has to be reachable before the unscoped one answers.
  { key: '$type', owners: ['$currentDate'], items: CURRENT_DATE_TYPES, label: 'Current date type' },
  // The key IS the operator, so it carries its own scope.
  { key: '$type', owners: [], items: BSON_TYPES, label: 'BSON type' },
  { key: '$meta', owners: [], items: META_VALUES, label: 'Metadata' },

  { key: 'to', owners: ['$convert'], items: BSON_TYPES, label: 'Convert to' },
  { key: 'unit', owners: DATE_UNIT_OWNERS, items: DATE_UNITS, label: 'Date unit' },
  {
    key: 'startOfWeek',
    owners: ['$dateDiff', '$dateTrunc'],
    items: START_OF_WEEK,
    label: 'Week start'
  },
  { key: 'level', owners: ['readConcern'], items: READ_CONCERN_LEVELS, label: 'Read concern' },
  { key: 'locale', owners: ['collation'], items: COLLATION_LOCALES, label: 'Locale' },
  {
    key: 'bsonType',
    owners: ['$jsonSchema'],
    items: JSON_SCHEMA_TYPES,
    label: 'JSON Schema type'
  },
  // `type` means different things by owner: Atlas Search geo clauses (first, as narrower),
  // `$geometry` and `$jsonSchema`; a plain `find({ type })` has none.
  { key: 'type', owners: ['geoShape'], items: SEARCH_GEO_SHAPE_TYPES, label: 'GeoJSON type' },
  { key: 'type', owners: ['geoWithin'], items: SEARCH_GEO_WITHIN_TYPES, label: 'GeoJSON type' },
  { key: 'type', owners: ['origin'], items: SEARCH_GEO_POINT_TYPE, label: 'GeoJSON type' },
  // `$geometry` is the MQL operator and takes all seven. Its own key is the owner, so a Search
  // clause's plain `geometry` does not borrow this entry — the three above own those.
  { key: 'type', owners: ['$geometry'], items: GEOJSON_TYPES, label: 'GeoJSON type' },
  { key: 'type', owners: ['$jsonSchema'], items: JSON_TYPES, label: 'JSON Schema type' },
  { key: 'whenMatched', owners: ['$merge'], items: MERGE_WHEN_MATCHED, label: 'When matched' },
  {
    key: 'whenNotMatched',
    owners: ['$merge'],
    items: MERGE_WHEN_NOT_MATCHED,
    label: 'When not matched'
  },
  // Two unrelated options share the name. A time-series `granularity` is a bucket span —
  // written under `$out` and as a `createCollection` option — and `$bucketAuto`'s is a preferred
  // number series.
  {
    key: 'granularity',
    owners: ['$out', 'createCollection'],
    items: TIMESERIES_GRANULARITY,
    label: 'Time-series granularity'
  },
  {
    key: 'granularity',
    owners: ['$bucketAuto'],
    items: GRANULARITY_VALUES,
    label: 'Granularity'
  },
  {
    key: 'normalization',
    owners: ['$score', '$scoreFusion'],
    items: NORMALIZATION_VALUES,
    label: 'Normalization'
  },
  // `method` also means two things. `$fill` picks how a gap is filled; `$median` and `$percentile`
  // take the single literal "approximate".
  { key: 'method', owners: ['$fill'], items: FILL_METHODS, label: 'Fill method' },
  // A third `method`: how a `$scoreFusion` combines its input pipelines' scores.
  {
    key: 'method',
    owners: ['$scoreFusion'],
    items: FUSION_COMBINATION_METHODS,
    label: 'Combination method'
  },
  // Atlas Search clause options with closed sets, owned by both search stages.
  {
    key: 'matchCriteria',
    owners: SEARCH_STAGES,
    items: SEARCH_MATCH_CRITERIA,
    label: 'Match'
  },
  { key: 'algorithm', owners: ['$queryStats'], items: QUERY_STATS_ALGORITHMS, label: 'Algorithm' },
  // `count.type` belongs to the stages, `count` being too common a key; a facet definition's
  // `type` is nearer, so its entry comes first.
  { key: 'type', owners: ['facets'], items: SEARCH_FACET_TYPES, label: 'Facet type' },
  { key: 'noData', owners: ['sort'], items: SEARCH_SORT_NO_DATA, label: 'Missing values' },
  {
    key: 'type',
    owners: ['$search', '$searchMeta'],
    items: SEARCH_COUNT_TYPES,
    label: 'Count type'
  },
  { key: 'tokenOrder', owners: SEARCH_STAGES, items: SEARCH_TOKEN_ORDER, label: 'Token order' },
  { key: 'relation', owners: SEARCH_STAGES, items: SEARCH_GEO_RELATION, label: 'Geo relation' },
  {
    key: 'spanToReturn',
    owners: SEARCH_STAGES,
    items: SEARCH_SPAN_TO_RETURN,
    label: 'Span to return'
  },
  {
    key: 'method',
    owners: ['$median', '$percentile'],
    items: PERCENTILE_METHODS,
    label: 'Method'
  },
  // `$convert` also has a `format`, and it is a binData format rather than a date one — which is
  // why the owners are named rather than derived from "declares a `format` key".
  {
    key: 'format',
    owners: ['$dateToString', '$dateFromString'],
    items: DATE_FORMAT_SPECIFIERS,
    label: 'Date format'
  },
  // `$convert`'s `format` is a binData spelling, not a date pattern — a different set under the
  // same key, told apart by its owner exactly like `method` and `granularity`.
  {
    key: 'format',
    owners: ['$convert'],
    items: CONVERT_BINDATA_FORMATS,
    label: 'binData format'
  },
  { key: 'timezone', owners: TIMEZONE_OWNERS, items: TIMEZONE_VALUES, label: 'Timezone' },
  { key: 'bounds', owners: ['$densify'], items: DENSIFY_BOUNDS, label: 'Densify bounds' },
  // Both window forms take the same two symbolic ends, as ARRAY elements.
  {
    key: 'documents',
    owners: ['$setWindowFields'],
    items: WINDOW_BOUNDS,
    label: 'Window bound'
  },
  { key: 'range', owners: ['$setWindowFields'], items: WINDOW_BOUNDS, label: 'Window bound' },
  {
    key: 'fullDocument',
    owners: ['$changeStream', 'watch'],
    items: CHANGE_STREAM_FULL_DOCUMENT,
    label: 'Full document'
  },
  {
    key: 'fullDocumentBeforeChange',
    owners: ['$changeStream', 'watch'],
    items: CHANGE_STREAM_BEFORE_CHANGE,
    label: 'Pre-image'
  }
];

/** Every operator named as an owner, for the schema-parity test to check. */
export const STRING_VALUE_OWNERS: ReadonlyArray<{ key: string; owners: readonly string[] }> =
  RULES.map(({ key, owners }) => ({ key, owners }));

export function stringValuesForKey(
  propKey: string | null,
  enclosingKeys: readonly string[],
  /** Plain-key owners do not apply in a query predicate, where keys are application fields. */
  plainKeyOwners = true
): StringValueContext[] {
  if (!propKey) return [];
  const candidates = RULES.filter((r) => r.key === propKey);
  if (candidates.length === 0) return [];

  // The nearest claiming level answers, before the unscoped rules.
  for (const name of enclosingKeys) {
    if (!plainKeyOwners && !name.startsWith('$')) continue;
    const matched = candidates.filter((r) => r.owners.includes(name));
    if (matched.length > 0) return matched.map(({ items, label }) => ({ items, label }));
  }

  // Otherwise a key that is its own scope answers.
  const unscoped = candidates.filter((r) => r.owners.length === 0);
  if (unscoped.length > 0) return unscoped.map(({ items, label }) => ({ items, label }));
  return [];
}

/**
 * The field whose values belong in this string, directly or through a comparison operator, from the
 * AST first.
 */
export function enumFieldAt(
  fullText: string,
  stringStartOffset: number,
  operatorValueField: string | null
): string | null {
  const key = detectPropertyKey(fullText, stringStartOffset);
  if (key === null) return operatorValueField;
  if (!key.startsWith('$')) return key;
  return ENUM_PROPAGATING_OPERATORS.has(key) ? operatorValueField : null;
}
