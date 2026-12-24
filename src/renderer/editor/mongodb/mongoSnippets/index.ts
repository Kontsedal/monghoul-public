/**
 * MongoDB completion snippets: every operator, stage, expression and accumulator the editor offers,
 * one file per family. `sortText` orders an unfiltered list by plain string comparison, so each
 * family has a prefix (`a` stages, `b` accumulators, `c` expressions, `d` query, `e` update, `g`
 * cursor, `w` window), and later additions take a higher second character so the everyday operators
 * sort first.
 *
 * These lists are one of three descriptions of the same surface, with `mongodbTypesTemplate.ts`
 * (the injected `.d.ts`) and `aggregationBuilder/stageDefinitions.ts`. Change all
 * three together.
 */

import { ACCUMULATORS as COMMON_ACCUMULATORS } from './accumulators';
import { EXTRA_ACCUMULATORS } from './accumulatorsExtra';
import { CURSOR_METHODS as COMMON_CURSOR_METHODS } from './cursorMethods';
import { EXTRA_CURSOR_METHODS } from './cursorMethodsExtra';
import { ARITHMETIC_EXPRESSIONS } from './expressions/arithmetic';
import { ARRAY_EXPRESSIONS } from './expressions/array';
import { COMMON_EXPRESSIONS } from './expressions/common';
import { DATE_EXPRESSIONS } from './expressions/date';
import { MISC_EXPRESSIONS } from './expressions/misc';
import { SET_EXPRESSIONS } from './expressions/set';
import { STRING_EXPRESSIONS } from './expressions/string';
import { TRIGONOMETRY_EXPRESSIONS } from './expressions/trigonometry';
import { TYPE_EXPRESSIONS } from './expressions/type';
import { POSITIONAL_OPERATORS } from './positionalOperators';
import { QUERY_OPERATORS as COMMON_QUERY_OPERATORS } from './queryOperators';
import { EXTRA_QUERY_OPERATORS } from './queryOperatorsExtra';
import { AGGREGATION_STAGES as COMMON_AGGREGATION_STAGES } from './stages';
import { EXTRA_AGGREGATION_STAGES } from './stagesExtra';
import type { MongoSnippet } from './types';
import { UPDATE_OPERATORS as COMMON_UPDATE_OPERATORS } from './updateOperators';
import { EXTRA_UPDATE_OPERATORS } from './updateOperatorsExtra';

export { ACCUMULATOR_FORM_EXPRESSIONS } from './expressions/accumulatorForms';
export { GEO_SHAPES } from './geoShapes';
export { SHELL_CONSTRUCTORS } from './shellConstructors';
export {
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
  JSON_SCHEMA_KEYWORDS,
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
  TIMESERIES_GRANULARITY,
  TIMEZONE_VALUES,
  WINDOW_BOUNDS
} from './stringValues';
export { SYSTEM_VARIABLES } from './systemVariables';
export type {
  MongoSnippet,
  ShellConstructor,
  StringValueSuggestion,
  SystemVariable
} from './types';
export { WINDOW_OPERATORS } from './windowOperators';

/** Every aggregation pipeline stage, common ones first. */
export const AGGREGATION_STAGES: MongoSnippet[] = [
  ...COMMON_AGGREGATION_STAGES,
  ...EXTRA_AGGREGATION_STAGES
];

/**
 * Every accumulator. Valid in `$group`, `$bucket`, `$bucketAuto`, the sub-pipelines of `$facet`
 * and — alongside the window operators — in `$setWindowFields.output`.
 */
export const ACCUMULATORS: MongoSnippet[] = [...COMMON_ACCUMULATORS, ...EXTRA_ACCUMULATORS];

/**
 * Every aggregation expression operator.
 *
 * This is the list with no type-level safety net behind it: expression positions are `any` in
 * the injected `.d.ts`, so an operator missing here is one the editor cannot offer at all.
 */
export const EXPRESSIONS: MongoSnippet[] = [
  ...COMMON_EXPRESSIONS,
  ...ARITHMETIC_EXPRESSIONS,
  ...ARRAY_EXPRESSIONS,
  ...STRING_EXPRESSIONS,
  ...DATE_EXPRESSIONS,
  ...TYPE_EXPRESSIONS,
  ...SET_EXPRESSIONS,
  ...TRIGONOMETRY_EXPRESSIONS,
  ...MISC_EXPRESSIONS
];

/** Every query operator valid in a filter document or `$match`. */
export const QUERY_OPERATORS: MongoSnippet[] = [
  ...COMMON_QUERY_OPERATORS,
  ...EXTRA_QUERY_OPERATORS
];

/**
 * Every update operator, plus the array modifiers and positional forms.
 *
 * The modifiers (`$each`, `$position`, `$slice`, `$sort`) only mean anything inside a `$push`
 * or `$addToSet`, and the positional forms are part of a field PATH rather than a value — both
 * are here because the alternative was offering them nowhere.
 */
export const UPDATE_OPERATORS: MongoSnippet[] = [
  ...COMMON_UPDATE_OPERATORS,
  ...EXTRA_UPDATE_OPERATORS,
  ...POSITIONAL_OPERATORS
];

/** Methods offered after `).` on a cursor. */
export const CURSOR_METHODS: MongoSnippet[] = [...COMMON_CURSOR_METHODS, ...EXTRA_CURSOR_METHODS];
