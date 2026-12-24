import { STRING_VALUE_OWNERS } from '@renderer/editor/mongodb/completion/stringValueContexts';
import { MONGODB_TYPES_TEMPLATE } from '@renderer/editor/mongodb/mongodbTypesTemplate';
import {
  ACCUMULATORS,
  AGGREGATION_STAGES,
  EXPRESSIONS,
  GEO_SHAPES,
  JSON_SCHEMA_KEYWORDS,
  type MongoSnippet,
  QUERY_OPERATORS,
  WINDOW_OPERATORS
} from '@renderer/editor/mongodb/mongoSnippets';
import type { OperatorField } from '@renderer/editor/mongodb/operatorSchemas';
import {
  OPERATOR_SCHEMAS,
  operatorFields,
  operatorFieldsAt
} from '@renderer/editor/mongodb/operatorSchemas';
import { describe, expect, it } from 'vitest';

/**
 * The body schemas: the source of the inner autocomplete, and the one description of an
 * operator's options this repo owns outright.
 *
 * Two things can rot here and neither is visible at runtime: an operator can gain a keyed body
 * in the snippets without gaining a schema (so the snippet inserts keys the editor cannot then
 * complete), and a schema can disagree with the `.d.ts` interface covering the same operator
 * (so the completion list and the type checker describe different MongoDB).
 */

/** A snippet whose insert text contains a `{ key: … }` body — those need a schema. */
const hasKeyedBody = (s: MongoSnippet): boolean =>
  /:\s*\{[^}]*\b[A-Za-z_][\w]*\s*:/.test(s.insertText);

/** Keys declared for `iface.$operator` in the injected `.d.ts`. */
const declaredKeys = (iface: string, operator: string): string[] | null => {
  const block = MONGODB_TYPES_TEMPLATE.match(
    new RegExp(`interface ${iface}[^{]*\\{([\\s\\S]*?)\\n  \\}`, 'm')
  );
  if (!block) return null;
  const line = block[1]!.split('\n').find((l) => new RegExp(`^\\s*\\${operator}\\??\\s*:`).test(l));
  if (!line) return null;
  const body = line.slice(line.indexOf(':') + 1);
  // Only the first object literal in the declaration; a nested one belongs to a sub-key.
  const open = body.indexOf('{');
  if (open === -1) return null;
  let depth = 0;
  let end = -1;
  for (let i = open; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const inner = body.slice(open + 1, end);
  // Top-level keys only: skip anything nested one level deeper.
  const keys: string[] = [];
  let d = 0;
  for (const part of inner.split(/([{}])/)) {
    if (part === '{') d++;
    else if (part === '}') d--;
    else if (d === 0) {
      for (const m of part.matchAll(/(?:^|;)\s*([A-Za-z_][\w]*)\??\s*:/g)) keys.push(m[1]!);
    }
  }
  return keys;
};

describe('every operator with a keyed body has a schema', () => {
  const families: Array<[string, MongoSnippet[]]> = [
    ['stages', AGGREGATION_STAGES],
    ['expressions', EXPRESSIONS],
    ['accumulators', ACCUMULATORS],
    ['window operators', WINDOW_OPERATORS],
    ['query operators', QUERY_OPERATORS],
    ['geo shapes', GEO_SHAPES]
  ];

  it.each(families)('%s', (_name, snippets) => {
    // `$facet` bodies are user-named fields rather than fixed options, so a snippet showing
    // `byStatus:` is an example and not a schema. The geospatial operators are the other
    // exception: their body keys are themselves operators (`$geometry`, `$box`, `$maxDistance`)
    // offered by the GEO_SHAPES routing, so duplicating them here would list every shape twice.
    const dynamicBodies = new Set([
      '$facet',
      '$geoWithin',
      '$geoIntersects',
      '$near',
      '$nearSphere'
    ]);
    const missing = snippets
      .filter(hasKeyedBody)
      .map((s) => s.operator)
      .filter((op) => !dynamicBodies.has(op) && operatorFields(op).length === 0);
    expect([...new Set(missing)]).toEqual([]);
  });
});

describe('schemas agree with the injected .d.ts', () => {
  /** Operators whose body the `.d.ts` also describes, by the interface that describes it. */
  const crossChecks: Array<[string, string]> = [
    ['PipelineStage', '$lookup'],
    ['PipelineStage', '$graphLookup'],
    ['PipelineStage', '$merge'],
    ['PipelineStage', '$out'],
    ['PipelineStage', '$bucket'],
    ['PipelineStage', '$bucketAuto'],
    ['PipelineStage', '$densify'],
    ['PipelineStage', '$fill'],
    ['PipelineStage', '$geoNear'],
    ['PipelineStage', '$setWindowFields'],
    ['PipelineStage', '$vectorSearch'],
    ['PipelineStage', '$score'],
    ['PipelineStage', '$changeStream'],
    ['PipelineStage', '$collStats'],
    ['PipelineStage', '$currentOp'],
    ['AccumulatorOperators', '$top'],
    ['AccumulatorOperators', '$topN'],
    ['AccumulatorOperators', '$bottom'],
    ['AccumulatorOperators', '$bottomN'],
    ['AccumulatorOperators', '$firstN'],
    ['AccumulatorOperators', '$percentile'],
    ['AccumulatorOperators', '$accumulator'],
    ['WindowOperators', '$shift'],
    ['WindowOperators', '$expMovingAvg'],
    ['WindowOperators', '$derivative'],
    ['WindowOperators', '$minMaxScaler']
  ];

  it.each(crossChecks)('%s.%s declares the same keys the schema offers', (iface, operator) => {
    const declared = declaredKeys(iface, operator);
    expect(declared, `${iface}.${operator} is not declared in the template`).not.toBeNull();
    const offered = operatorFields(operator).map((f) => f.name);
    // The schema may not add keys the type does not know about, and the type may not carry keys the
    // schema never offers. Otherwise the two describe different MongoDB.
    expect([...offered].sort()).toEqual([...declared!].sort());
  });

  it('derives the $jsonSchema keys rather than copying them', () => {
    expect(operatorFields('$jsonSchema').map((f) => f.name)).toEqual([...JSON_SCHEMA_KEYWORDS]);
  });
});

describe('schema entries are well formed', () => {
  it('name every field, with a type hint and documentation', () => {
    const bad: string[] = [];
    for (const [operator, fields] of Object.entries(OPERATOR_SCHEMAS)) {
      for (const f of fields) {
        if (!f.name?.trim() || !f.detail?.trim() || !f.documentation?.trim()) {
          bad.push(`${operator}.${f.name || '<unnamed>'}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('never lists the same key twice for one operator', () => {
    const dupes: string[] = [];
    for (const [operator, fields] of Object.entries(OPERATOR_SCHEMAS)) {
      const seen = new Set<string>();
      for (const f of fields) {
        if (seen.has(f.name)) dupes.push(`${operator}.${f.name}`);
        seen.add(f.name);
      }
    }
    expect(dupes).toEqual([]);
  });

  it('marks at least one required key on the operators that have one', () => {
    // A body where everything is optional is possible ($collStats, $currentOp) but rare; these
    // are the ones where omitting a key is an error and the list should say so.
    for (const operator of ['$lookup', '$dateAdd', '$filter', '$vectorSearch', '$setField']) {
      expect(operatorFields(operator).some((f) => f.required)).toBe(true);
    }
  });

  it('answers with an empty list for an operator that takes no body', () => {
    expect(operatorFields('$toUpper')).toEqual([]);
    expect(operatorFields(null)).toEqual([]);
    expect(operatorFields(undefined)).toEqual([]);
  });
});

/**
 * `operatorFieldsAt` is the nested lookup. `operatorFields` compares top-level keys only, so
 * these cases cover what it does not: a static nested path, the dynamic-key rule, and the
 * boundary the dynamic-key rule gets wrong.
 */
describe('the string-value owners agree with the schema table', () => {
  /** Every operator that declares `name` anywhere in its body, at any depth. */
  const declaredBy = (name: string): Set<string> => {
    const owners = new Set<string>();
    const walk = (operator: string, fields: OperatorField[], seen: Set<string>): void => {
      for (const f of fields) {
        if (f.name === name) owners.add(operator);
        if (f.fields) walk(operator, f.fields, seen);
        // A `sameAs` pointer is part of the operator's reachable schema, not a different one:
        // `$search`'s `span` points at the span clauses, and `spanToReturn` lives inside those.
        // Without following it, a key that is declared under an owner reads as one that is not.
        // `seen` stops the unbounded nesting, a schema inside a schema, from recursing.
        if (f.sameAs && !seen.has(f.sameAs)) {
          const target = OPERATOR_SCHEMAS[f.sameAs];
          if (target) walk(operator, target, new Set([...seen, f.sameAs]));
        }
      }
    };
    for (const [operator, fields] of Object.entries(OPERATOR_SCHEMAS)) {
      walk(operator, fields, new Set([operator]));
    }
    return owners;
  };

  it('names no OPERATOR that does not declare the key', () => {
    // The owner lists are hand-written: a derivation would be wrong for `format`, which
    // `$convert` also declares with a completely different meaning, and would silently empty
    // `timezone` on the thirteen date-parts operators that have no schema entry at all. So the
    // half that can be checked is checked: an operator named as an owner must have the key.
    //
    // Non-operator owners (`readConcern`, `collation`, `timeseries`, `range`, `window`) and the
    // date-parts operators are the deliberate exceptions, listed rather than pattern-matched.
    const NOT_IN_THE_TABLE = new Set([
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
      '$isoWeekYear',
      // `$currentDate`'s body is `{ <field>: { $type: … } }`. The field name is the user's, so
      // the `$type` sits one dynamic level down and no schema table can declare it against the
      // operator. The rule still has to name `$currentDate` as the owner, because `$type` is also
      // a query operator that is its own scope and would otherwise answer with the BSON aliases.
      '$currentDate'
    ]);
    const wrong: string[] = [];
    for (const { key, owners } of STRING_VALUE_OWNERS) {
      for (const owner of owners) {
        if (!owner.startsWith('$') || NOT_IN_THE_TABLE.has(owner)) continue;
        if (!declaredBy(key).has(owner)) wrong.push(`${owner}.${key}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('scopes every rule — an unscoped one would fire on any field of that name', () => {
    // The one exemption is a key that IS an operator, which is its own scope.
    const unscoped = STRING_VALUE_OWNERS.filter(
      (r) => r.owners.length === 0 && !r.key.startsWith('$')
    );
    expect(unscoped).toEqual([]);
  });
});

describe('operatorFieldsAt', () => {
  const names = (operator: string, path: string[]): string[] =>
    operatorFieldsAt(operator, path).map((f) => f.name);

  it('answers with the operator’s own keys for an empty path', () => {
    expect(names('$lookup', [])).toEqual(operatorFields('$lookup').map((f) => f.name));
  });

  it('descends a STATIC nested path', () => {
    expect(names('$switch', ['branches'])).toEqual(['case', 'then']);
  });

  it('swallows exactly ONE user-named segment after a dynamic-key field', () => {
    // `$fill.output` maps names the user chose to a `{ value }` or `{ method }` document, so the
    // table cannot know the middle segment.
    expect(names('$fill', ['output', 'sales']).sort()).toEqual(['method', 'value']);
    expect(names('$fill', ['output', 'anythingElse']).sort()).toEqual(['method', 'value']);
  });

  it('answers with NOTHING at the dynamic key’s own level', () => {
    // The cursor is where the user is about to type the name. The child fields are one level
    // further in, so offering them here would put `value` and `method` at a key position.
    expect(names('$fill', ['output'])).toEqual([]);
  });

  it('answers with nothing for a path that does not exist', () => {
    expect(names('$lookup', ['nope'])).toEqual([]);
    expect(names('$lookup', ['from'])).toEqual([]); // a leaf, not a document
    expect(names('$fill', ['output', 'sales', 'deeper'])).toEqual([]);
    expect(operatorFieldsAt(null, ['x'])).toEqual([]);
    expect(operatorFieldsAt('$notAnOperator', [])).toEqual([]);
  });
});
