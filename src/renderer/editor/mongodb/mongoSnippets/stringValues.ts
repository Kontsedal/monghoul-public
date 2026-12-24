/**
 * Completions offered INSIDE a string literal, where the valid values are a closed set: BSON
 * type names, date units, read-concern levels, collation locales and the JSON Schema vocabulary.
 */
import type { StringValueSuggestion } from './types';

export const BSON_TYPES: StringValueSuggestion[] = [
  { value: 'double', detail: '64-bit floating point' },
  { value: 'string', detail: 'UTF-8 string' },
  { value: 'object', detail: 'Embedded document' },
  { value: 'array', detail: 'Array' },
  { value: 'binData', detail: 'Binary data' },
  { value: 'objectId', detail: '12-byte ObjectId' },
  { value: 'bool', detail: 'Boolean' },
  { value: 'date', detail: 'Date' },
  { value: 'null', detail: 'Null value' },
  { value: 'regex', detail: 'Regular expression' },
  { value: 'javascript', detail: 'JavaScript code' },
  { value: 'int', detail: '32-bit integer' },
  { value: 'timestamp', detail: 'BSON Timestamp' },
  { value: 'long', detail: '64-bit integer' },
  { value: 'decimal', detail: '128-bit decimal' },
  { value: 'minKey', detail: 'MinKey' },
  { value: 'maxKey', detail: 'MaxKey' },
  { value: 'number', detail: 'Any numeric type (alias)' },
  // Rarely written by hand, but $type is also how you FIND documents still carrying one of
  // these — which is usually the moment someone needs the name and cannot remember it.
  { value: 'undefined', detail: 'Deprecated undefined value' },
  { value: 'dbPointer', detail: 'Deprecated DBPointer' },
  { value: 'symbol', detail: 'Deprecated symbol' },
  { value: 'javascriptWithScope', detail: 'Deprecated JavaScript with scope' }
];

/** Date units for $dateAdd, $dateDiff, $dateSubtract, $dateTrunc, $densify */
export const DATE_UNITS: StringValueSuggestion[] = [
  { value: 'year', detail: 'Calendar year' },
  { value: 'quarter', detail: 'Calendar quarter' },
  { value: 'month', detail: 'Calendar month' },
  { value: 'week', detail: 'Calendar week' },
  { value: 'day', detail: 'Calendar day' },
  { value: 'hour', detail: 'Hour' },
  { value: 'minute', detail: 'Minute' },
  { value: 'second', detail: 'Second' },
  { value: 'millisecond', detail: 'Millisecond' }
];

export const READ_CONCERN_LEVELS: StringValueSuggestion[] = [
  { value: 'local', detail: 'Default — returns most recent data on this node' },
  { value: 'majority', detail: 'Returns data acknowledged by majority of nodes' },
  { value: 'linearizable', detail: 'Strongest — reflects all successful majority writes' },
  { value: 'snapshot', detail: 'For multi-document transactions' },
  { value: 'available', detail: 'Fastest — no guarantee of consistency' }
];

/** Common collation locales */
export const COLLATION_LOCALES: StringValueSuggestion[] = [
  { value: 'en', detail: 'English' },
  { value: 'en_US', detail: 'English (US)' },
  { value: 'fr', detail: 'French' },
  { value: 'de', detail: 'German' },
  { value: 'es', detail: 'Spanish' },
  { value: 'pt', detail: 'Portuguese' },
  { value: 'it', detail: 'Italian' },
  { value: 'zh', detail: 'Chinese' },
  { value: 'ja', detail: 'Japanese' },
  { value: 'ko', detail: 'Korean' },
  { value: 'ar', detail: 'Arabic' },
  { value: 'ru', detail: 'Russian' },
  { value: 'uk', detail: 'Ukrainian' },
  { value: 'simple', detail: 'Simple binary comparison' }
];

/** `$jsonSchema`'s `type` values: a different set from `bsonType`'s aliases. */
export const JSON_TYPES: StringValueSuggestion[] = [
  { value: 'object', detail: 'Document' },
  { value: 'array', detail: 'Array' },
  { value: 'number', detail: 'Any numeric type' },
  { value: 'boolean', detail: 'Boolean' },
  { value: 'string', detail: 'String' },
  { value: 'null', detail: 'Null' }
];

/** The BSON aliases `$jsonSchema`'s `bsonType` accepts — not the same set as `type` above. */
export const JSON_SCHEMA_TYPES: StringValueSuggestion[] = [
  { value: 'object', detail: 'Document' },
  { value: 'array', detail: 'Array' },
  { value: 'string', detail: 'String' },
  { value: 'number', detail: 'Any numeric type' },
  { value: 'boolean', detail: 'Boolean' },
  { value: 'null', detail: 'Null' },
  { value: 'objectId', detail: 'ObjectId' },
  { value: 'date', detail: 'Date' },
  { value: 'int', detail: '32-bit integer' },
  { value: 'long', detail: '64-bit integer' },
  { value: 'double', detail: '64-bit float' },
  { value: 'decimal', detail: '128-bit decimal' },
  { value: 'binData', detail: 'Binary data' },
  { value: 'regex', detail: 'Regular expression' },
  { value: 'timestamp', detail: 'BSON Timestamp' }
];

/** `$queryStats.transformIdentifiers.algorithm` — the one transformation it accepts. */
export const QUERY_STATS_ALGORITHMS: StringValueSuggestion[] = [
  { value: 'hmac-sha-256', detail: 'The only algorithm MongoDB implements' }
];

/** Atlas Search `count.type`. */
export const SEARCH_COUNT_TYPES: StringValueSuggestion[] = [
  { value: 'lowerBound', detail: 'Count exactly up to the threshold, then estimate (default)' },
  { value: 'total', detail: 'Count every matching document' }
];

/** A `facet` definition's `type` — the three documented facet kinds. */
export const SEARCH_FACET_TYPES: StringValueSuggestion[] = [
  { value: 'string', detail: 'Bucket by a token-indexed string field' },
  { value: 'number', detail: 'Bucket by numeric boundaries' },
  { value: 'date', detail: 'Bucket by date boundaries' }
];

/** Where documents missing the sorted field go, in `$search`'s structured sort form. */
export const SEARCH_SORT_NO_DATA: StringValueSuggestion[] = [
  { value: 'lowest', detail: 'Treat a missing value as the lowest' },
  { value: 'highest', detail: 'Treat a missing value as the highest' }
];

/**
 * `$currentDate`'s `$type` values, owner-scoped so the query operator's 22 aliases do not apply.
 */
export const CURRENT_DATE_TYPES: StringValueSuggestion[] = [
  { value: 'date', detail: 'A Date (the default)' },
  { value: 'timestamp', detail: 'A BSON Timestamp' }
];

/**
 * JSON Schema keywords as the manual groups them; `encrypt` keywords are left out of validators.
 */
export const JSON_SCHEMA_KEYWORDS: string[] = [
  // Types — `bsonType` takes a BSON alias, `type` takes a JSON type, and they are not the same set
  'bsonType',
  'type',
  'enum',
  // Composition
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  // Objects
  'required',
  'properties',
  'patternProperties',
  'additionalProperties',
  'dependencies',
  'minProperties',
  'maxProperties',
  // Arrays
  'items',
  'additionalItems',
  'minItems',
  'maxItems',
  'uniqueItems',
  // Numbers
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  // Strings
  'minLength',
  'maxLength',
  'pattern',
  // Metadata
  'title',
  'description'
];

/** What `$meta` can read; each detail says what it requires. */
export const META_VALUES: StringValueSuggestion[] = [
  { value: 'textScore', detail: 'Relevance of a $text match' },
  { value: 'indexKey', detail: 'The index key used, for debugging' },
  { value: 'sortKey', detail: 'The sort key, in a sharded merge' },
  { value: 'recordId', detail: 'The storage-engine record id' },
  { value: 'searchScore', detail: 'Atlas Search relevance' },
  { value: 'searchHighlights', detail: 'Atlas Search highlighted snippets' },
  { value: 'searchScoreDetails', detail: 'Atlas Search score breakdown' },
  { value: 'vectorSearchScore', detail: 'Atlas $vectorSearch similarity' },
  { value: 'score', detail: 'The score set by $score or a fusion stage' },
  { value: 'scoreDetails', detail: 'How a fusion stage combined its inputs' }
];

/** The symbolic window bounds, written as array elements. */
export const WINDOW_BOUNDS: StringValueSuggestion[] = [
  { value: 'current', detail: 'The current document' },
  { value: 'unbounded', detail: 'The first or last document of the partition' }
];

/** `$densify.range.bounds` — how far the generated values reach. */
export const DENSIFY_BOUNDS: StringValueSuggestion[] = [
  { value: 'full', detail: 'Span the whole collection, or the whole partition set' },
  { value: 'partition', detail: 'Span each partition independently' }
];

/** `$changeStream.fullDocument` — which copy of the document each event carries. */
export const CHANGE_STREAM_FULL_DOCUMENT: StringValueSuggestion[] = [
  { value: 'default', detail: 'Only the delta, for an update' },
  { value: 'updateLookup', detail: 'Look the current document up after the change' },
  { value: 'whenAvailable', detail: 'The post-image if one was recorded' },
  { value: 'required', detail: 'The post-image, and an error when there is none' }
];

/** `$changeStream.fullDocumentBeforeChange` — the PRE-image, which is a shorter list. */
export const CHANGE_STREAM_BEFORE_CHANGE: StringValueSuggestion[] = [
  { value: 'off', detail: 'Do not include the pre-image' },
  { value: 'whenAvailable', detail: 'The pre-image if one was recorded' },
  { value: 'required', detail: 'The pre-image, and an error when there is none' }
];

/** `$convert.format` for binData (MongoDB 8.0), apart from the date `format`. */
export const CONVERT_BINDATA_FORMATS: StringValueSuggestion[] = [
  { value: 'base64', detail: 'Standard base64' },
  { value: 'base64url', detail: 'URL-safe base64' },
  { value: 'hex', detail: 'Hexadecimal' },
  { value: 'utf8', detail: 'UTF-8 text' },
  { value: 'uuid', detail: 'A UUID string' },
  { value: 'auto', detail: 'Infer from the input' }
];

/** `$merge.whenMatched` — what to do when a document with the same `on` value already exists. */
export const MERGE_WHEN_MATCHED: StringValueSuggestion[] = [
  { value: 'merge', detail: 'Default — merge the two documents field by field' },
  { value: 'replace', detail: 'Replace the existing document entirely' },
  { value: 'keepExisting', detail: 'Leave the existing document untouched' },
  { value: 'fail', detail: 'Stop the aggregation with an error' }
];

/** `$merge.whenNotMatched` — what to do when no existing document matches. */
export const MERGE_WHEN_NOT_MATCHED: StringValueSuggestion[] = [
  { value: 'insert', detail: 'Default — insert the document' },
  { value: 'discard', detail: 'Drop it silently' },
  { value: 'fail', detail: 'Stop the aggregation with an error' }
];

/** `$bucketAuto.granularity` — the preferred number series for generated boundaries. */
export const GRANULARITY_VALUES: StringValueSuggestion[] = [
  { value: 'R5', detail: 'Renard series R5' },
  { value: 'R10', detail: 'Renard series R10' },
  { value: 'R20', detail: 'Renard series R20' },
  { value: 'R40', detail: 'Renard series R40' },
  { value: 'R80', detail: 'Renard series R80' },
  { value: '1-2-5', detail: 'The 1-2-5 series' },
  { value: 'E6', detail: 'E-series E6' },
  { value: 'E12', detail: 'E-series E12' },
  { value: 'E24', detail: 'E-series E24' },
  { value: 'E48', detail: 'E-series E48' },
  { value: 'E96', detail: 'E-series E96' },
  { value: 'E192', detail: 'E-series E192' },
  { value: 'POWERSOF2', detail: 'Powers of two' }
];

/** `$score.normalization` and `$scoreFusion.input.normalization`. */
export const NORMALIZATION_VALUES: StringValueSuggestion[] = [
  { value: 'none', detail: 'Use the score unchanged' },
  { value: 'sigmoid', detail: 'Map to 0-1 with 1 / (1 + e^-x)' },
  { value: 'minMaxScaler', detail: 'Rescale the observed minimum and maximum onto 0 and 1' }
];

/** `$scoreFusion.combination.method` — how the input pipelines' scores are combined. */
export const FUSION_COMBINATION_METHODS: StringValueSuggestion[] = [
  { value: 'avg', detail: 'Average the scores, weighted by `weights` (default)' },
  { value: 'expression', detail: 'Combine them with the `expression` given instead' }
];

/** Atlas Search `text.matchCriteria` — how many of the terms have to match. */
export const SEARCH_MATCH_CRITERIA: StringValueSuggestion[] = [
  { value: 'any', detail: 'At least one term matches (default)' },
  { value: 'all', detail: 'Every term must match' }
];

/** Atlas Search `autocomplete.tokenOrder`. */
export const SEARCH_TOKEN_ORDER: StringValueSuggestion[] = [
  { value: 'any', detail: 'Tokens may appear in any order (default)' },
  { value: 'sequential', detail: 'Tokens must appear in the order written' }
];

/** Atlas Search `geoShape.relation` — how the shape and the indexed geometry relate. */
export const SEARCH_GEO_RELATION: StringValueSuggestion[] = [
  { value: 'contains', detail: 'The indexed geometry contains the shape' },
  { value: 'disjoint', detail: 'They do not intersect' },
  { value: 'intersects', detail: 'They share any point' },
  { value: 'within', detail: 'The indexed geometry lies inside the shape' }
];

/** Atlas Search `span.contains.spanToReturn` — which of the two spans the match returns. */
export const SEARCH_SPAN_TO_RETURN: StringValueSuggestion[] = [
  { value: 'inner', detail: 'Return the enclosed span' },
  { value: 'outer', detail: 'Return the enclosing span' }
];

/** `$fill.output.<field>.method`. */
export const FILL_METHODS: StringValueSuggestion[] = [
  { value: 'linear', detail: 'Interpolate between the surrounding values' },
  { value: 'locf', detail: 'Carry the last observed value forward' }
];

/** `$dateToString.format` and `$dateFromString.format` specifiers. */
export const DATE_FORMAT_SPECIFIERS: StringValueSuggestion[] = [
  { value: '%Y-%m-%d', detail: 'Date — 2026-08-31' },
  { value: '%Y-%m-%dT%H:%M:%S.%LZ', detail: 'Full ISO 8601 timestamp' },
  { value: '%H:%M:%S', detail: 'Time of day' },
  { value: '%Y', detail: 'Year, 4 digits' },
  { value: '%m', detail: 'Month, 01-12' },
  { value: '%d', detail: 'Day of month, 01-31' },
  { value: '%H', detail: 'Hour, 00-23' },
  { value: '%M', detail: 'Minute, 00-59' },
  { value: '%S', detail: 'Second, 00-60' },
  { value: '%L', detail: 'Millisecond, 000-999' },
  { value: '%j', detail: 'Day of year, 001-366' },
  { value: '%w', detail: 'Day of week, 1 (Sunday) to 7' },
  { value: '%U', detail: 'Week of year, 00-53' },
  { value: '%G', detail: 'ISO 8601 year' },
  { value: '%V', detail: 'ISO 8601 week of year' },
  { value: '%u', detail: 'ISO 8601 day of week, 1 (Monday) to 7' },
  { value: '%z', detail: 'UTC offset, +/-[hh][mm]' },
  { value: '%Z', detail: 'UTC offset in minutes' },
  { value: '%%', detail: 'A literal percent sign' }
];

/** Common IANA zones only; a raw UTC offset also works. */
export const TIMEZONE_VALUES: StringValueSuggestion[] = [
  { value: 'UTC', detail: 'Coordinated Universal Time' },
  { value: 'America/New_York', detail: 'US Eastern' },
  { value: 'America/Chicago', detail: 'US Central' },
  { value: 'America/Denver', detail: 'US Mountain' },
  { value: 'America/Los_Angeles', detail: 'US Pacific' },
  { value: 'America/Sao_Paulo', detail: 'Brazil' },
  { value: 'Europe/London', detail: 'UK' },
  { value: 'Europe/Berlin', detail: 'Central Europe' },
  { value: 'Europe/Kyiv', detail: 'Ukraine' },
  { value: 'Europe/Moscow', detail: 'Russia (Moscow)' },
  { value: 'Asia/Dubai', detail: 'Gulf' },
  { value: 'Asia/Kolkata', detail: 'India' },
  { value: 'Asia/Shanghai', detail: 'China' },
  { value: 'Asia/Tokyo', detail: 'Japan' },
  { value: 'Australia/Sydney', detail: 'Eastern Australia' },
  { value: '+00:00', detail: 'A raw UTC offset is also accepted' }
];

/** `$out.timeseries.granularity` — a time bucket, not the `$bucketAuto` number series. */
export const TIMESERIES_GRANULARITY: StringValueSuggestion[] = [
  { value: 'seconds', detail: 'Measurements arrive seconds apart' },
  { value: 'minutes', detail: 'Measurements arrive minutes apart' },
  { value: 'hours', detail: 'Measurements arrive hours apart' }
];

/** GeoJSON types for `$geometry.type`. */
export const GEOJSON_TYPES: StringValueSuggestion[] = [
  { value: 'Point', detail: 'A single position' },
  { value: 'LineString', detail: 'Two or more positions' },
  { value: 'Polygon', detail: 'A closed ring, plus any holes' },
  { value: 'MultiPoint', detail: 'Several positions' },
  { value: 'MultiLineString', detail: 'Several line strings' },
  { value: 'MultiPolygon', detail: 'Several polygons' },
  { value: 'GeometryCollection', detail: 'A mixture of the above' }
];

/** The GeoJSON types each Atlas Search geo clause accepts, as its page lists them. */
export const SEARCH_GEO_SHAPE_TYPES: StringValueSuggestion[] = [
  { value: 'Point', detail: 'A single position' },
  { value: 'LineString', detail: 'Two or more positions' },
  { value: 'Polygon', detail: 'A closed ring, plus any holes' },
  { value: 'MultiPolygon', detail: 'Several polygons' }
];

export const SEARCH_GEO_WITHIN_TYPES: StringValueSuggestion[] = [
  { value: 'Polygon', detail: 'A closed ring, plus any holes' },
  { value: 'MultiPolygon', detail: 'Several polygons' }
];

export const SEARCH_GEO_POINT_TYPE: StringValueSuggestion[] = [
  { value: 'Point', detail: 'The only type a search origin accepts' }
];

/** The only `method` MongoDB accepts for `$median` and `$percentile`. */
export const PERCENTILE_METHODS: StringValueSuggestion[] = [
  { value: 'approximate', detail: 'The only method these operators accept' }
];
