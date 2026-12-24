import { JSON_SCHEMA_KEYWORDS } from '../mongoSnippets';
import { ACCUMULATOR_SCHEMAS } from './accumulators';
import { EXPRESSION_SCHEMAS } from './expressions';
import { GEO_SCHEMAS } from './geo';
import { SEARCH_SCHEMAS } from './search';
import { STAGE_SCHEMAS } from './stages';
import { type OperatorField, WILDCARD_KEY } from './types';
import { UPDATE_OPERATOR_SCHEMAS } from './updateOperators';
import { WINDOW_SCHEMAS } from './windowOperators';

/**
 * The keys inside an operator's body: what completes after `{ $dateAdd: {` (`startDate`, `unit`,
 * `amount`, `timezone`). Monaco's TypeScript worker completes only stage bodies in a full query;
 * every expression position in the injected `.d.ts` is `any` on purpose, and the stage editor has
 * no `aggregate()` call at all. So both providers read this table. `operatorSchemas.client.test.ts` checks
 * it against the snippets and against `PipelineStage`, `AccumulatorOperators` and `WindowOperators`
 * in `mongodbTypesTemplate.ts`.
 */
export type { OperatorField } from './types';
export { WILDCARD_KEY } from './types';

/**
 * The JSON Schema vocabulary, derived from the keyword list and recursive, because a schema nests
 * without limit. It points at itself by name rather than nesting levels, so a walker of the tree
 * does not recurse forever. Three shapes hold a nested schema: a schema directly (`items`,
 * `additionalProperties`, `additionalItems`, `not`), an array of schemas (`allOf`, `anyOf`,
 * `oneOf`), and a map the user names (`properties`, `patternProperties`, `dependencies`), whose
 * name segment `dynamicKeys` swallows.
 */

/** Keywords whose value IS a schema, or an array of them. */
const SCHEMA_VALUED = new Set([
  'items',
  'additionalProperties',
  'additionalItems',
  'not',
  'allOf',
  'anyOf',
  'oneOf'
]);

/** Keywords whose value maps a name the USER chooses to a schema. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', 'dependencies']);

const JSON_SCHEMA_FIELDS: OperatorField[] = JSON_SCHEMA_KEYWORDS.map((name) => {
  const field: OperatorField = {
    name,
    detail: 'JSON Schema',
    documentation: `The \`${name}\` JSON Schema keyword.`
  };
  if (SCHEMA_MAPS.has(name)) {
    // The segment under it is a field name the user chose, so it is swallowed.
    field.dynamicKeys = true;
    field.sameAs = '$jsonSchema';
  } else if (SCHEMA_VALUED.has(name)) {
    field.sameAs = '$jsonSchema';
  }
  return field;
});

export const OPERATOR_SCHEMAS: Record<string, OperatorField[]> = {
  ...STAGE_SCHEMAS,
  ...EXPRESSION_SCHEMAS,
  ...ACCUMULATOR_SCHEMAS,
  ...WINDOW_SCHEMAS,
  ...GEO_SCHEMAS,
  ...SEARCH_SCHEMAS,
  ...UPDATE_OPERATOR_SCHEMAS,
  $jsonSchema: JSON_SCHEMA_FIELDS
};

/** The table as written, WILDCARD included — for descending only, never for offering. */
const rawOperatorFields = (operator: string | null | undefined): OperatorField[] =>
  operator ? (OPERATOR_SCHEMAS[operator] ?? []) : [];

/**
 * A wildcard is a way to DESCEND to the keys under a name the user chooses, never a key anyone
 * writes. Offering `*` in the list would be worse than the gap it closes, so it is dropped at
 * every exit from this module rather than at each of the three call sites — one of which read
 * `operatorFields` directly and duly offered it.
 */
const offerable = (fields: OperatorField[]): OperatorField[] =>
  fields.filter((f) => f.name !== WILDCARD_KEY);

/** The fields of `operator`'s body, or an empty array when it does not take one. */
export const operatorFields = (operator: string | null | undefined): OperatorField[] =>
  offerable(rawOperatorFields(operator));

/**
 * The fields at a key path inside an operator's body: `$switch` with `['branches']` gives `case`
 * and `then`. A `dynamicKeys` field swallows one user-named segment: `$fill` with `['output',
 * 'sales']` gives `value` and `method`.
 */
/**
 * Is the value at this path a document the table describes as having no keys? `operatorFieldsAt`
 * answers `[]` both for that and for "no schema here", which want opposite answers.
 */
/**
 * Is the value at this path a map whose keys the user names, such as `$lookup`'s `let`, `$bucket`'s
 * `output` or `$setWindowFields`' `sortBy`? No operator belongs there, but `operatorFieldsAt`
 * answers `[]` at this level, which looked like "unknown". One segment deeper is a value position:
 * a `let` value is an expression, a `$bucket` output value an accumulator.
 */
export const isDynamicKeyMapAt = (
  operator: string | null | undefined,
  path: readonly string[]
): boolean => {
  if (path.length === 0) return false;
  const parent = operatorFieldsAt(operator, path.slice(0, -1));
  const last = path[path.length - 1];
  return parent.find((f) => f.name === last)?.dynamicKeys === true;
};

export const isEmptyDocumentAt = (
  operator: string | null | undefined,
  path: readonly string[]
): boolean => {
  if (path.length === 0) return false;
  const parent = operatorFieldsAt(operator, path.slice(0, -1));
  const last = path[path.length - 1];
  return parent.find((f) => f.name === last)?.emptyDocument === true;
};

export const operatorFieldsAt = (
  operator: string | null | undefined,
  path: readonly string[]
): OperatorField[] => {
  let fields = rawOperatorFields(operator);

  for (let i = 0; i < path.length; i++) {
    const field =
      fields.find((f) => f.name === path[i]) ?? fields.find((f) => f.name === WILDCARD_KEY);
    // `sameAs` names another operator's body, resolved here rather than nested.
    const child = field?.sameAs ? rawOperatorFields(field.sameAs) : field?.fields;
    if (!field || !child) return [];
    if (field.dynamicKeys) {
      // The next segment is a name the USER chose and this table cannot know it. When there is no
      // next segment the cursor is AT that name's position — `$fill`'s `{ output: { | } }`, where
      // the user is about to type a field name — and the child fields are not in scope yet.
      // Descending anyway offered `value` and `method` one level too early.
      if (i + 1 >= path.length) return [];
      i += 1;
    }
    fields = child;
  }

  return offerable(fields);
};
