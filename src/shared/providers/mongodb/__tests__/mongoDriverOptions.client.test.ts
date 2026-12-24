import { MONGODB_TYPES_TEMPLATE } from '@renderer/editor/mongodb/mongodbTypesTemplate';
import {
  AGGREGATE_OPTIONS,
  DELETE_OPTIONS,
  type DriverOption,
  driverOptionsFor,
  FIND_AND_MODIFY_OPTIONS,
  FIND_OPTION_NAMES,
  FIND_OPTIONS,
  INSERT_OPTIONS,
  UPDATE_OPTIONS
} from '@shared/providers/mongodb/mongoDriverOptions';
import { describe, expect, it } from 'vitest';

/**
 * The option table and the injected `.d.ts` describe the same surface, so they have to agree.
 *
 * This is the surface that had three descriptions and three answers: the sandbox's own key list,
 * the `.d.ts` interfaces, and a completion provider that knew about neither and called `find`'s
 * second argument a projection. The list is shared with the sandbox now — one import, so those two
 * cannot differ — and the `.d.ts` stays hand-written because it needs real TYPES where this needs
 * names and prose. This test is what holds those two together instead.
 *
 * Same shape as `operatorCoverage.client.test.ts`, and for the same reason: a key missing from one of two
 * hand-maintained lists is invisible — nothing fails, the list is just one item shorter.
 */

/** The keys declared on one interface of the injected `.d.ts`. */
const declaredKeys = (interfaceName: string): string[] => {
  const start = MONGODB_TYPES_TEMPLATE.indexOf(`interface ${interfaceName}`);
  expect(start, `${interfaceName} is not in the template`).toBeGreaterThan(-1);
  const body = MONGODB_TYPES_TEMPLATE.slice(
    MONGODB_TYPES_TEMPLATE.indexOf('{', start) + 1,
    MONGODB_TYPES_TEMPLATE.indexOf('\n  }', start)
  );
  // A property line is `    name?: type;` at the interface's own indentation. Nested object types
  // are written inline on one line in this template, so no line-continuation handling is needed.
  return [...body.matchAll(/^\s{4}([A-Za-z_$][\w$]*)\??:/gm)].map((m) => m[1]!);
};

const names = (options: readonly DriverOption[]): string[] => options.map((o) => o.name).sort();

describe('the option table and the injected .d.ts agree', () => {
  it.each([
    ['FindOptions', FIND_OPTIONS],
    ['AggregateOptions', AGGREGATE_OPTIONS],
    ['UpdateOptions', UPDATE_OPTIONS],
    ['DeleteOptions', DELETE_OPTIONS],
    ['InsertOptions', INSERT_OPTIONS],
    ['FindOneAndModifyOptions', FIND_AND_MODIFY_OPTIONS]
  ])('%s declares exactly the keys the table offers', (interfaceName, options) => {
    expect(names(options)).toEqual(declaredKeys(interfaceName).sort());
  });
});

describe('the option table itself', () => {
  it('gives every option a detail and a documentation string', () => {
    const all = [
      ...FIND_OPTIONS,
      ...AGGREGATE_OPTIONS,
      ...UPDATE_OPTIONS,
      ...DELETE_OPTIONS,
      ...INSERT_OPTIONS,
      ...FIND_AND_MODIFY_OPTIONS
    ];
    for (const option of all) {
      expect(option.detail.length, option.name).toBeGreaterThan(0);
      expect(option.documentation.length, option.name).toBeGreaterThan(10);
    }
  });

  it('has no duplicate key within one set', () => {
    for (const set of [FIND_OPTIONS, UPDATE_OPTIONS, FIND_AND_MODIFY_OPTIONS]) {
      expect(new Set(names(set)).size).toBe(set.length);
    }
  });

  it('routes each method to its set, and an unknown method to none', () => {
    expect(driverOptionsFor('find')).toBe(FIND_OPTIONS);
    expect(driverOptionsFor('findOne')).toBe(FIND_OPTIONS);
    expect(driverOptionsFor('updateMany')).toBe(UPDATE_OPTIONS);
    expect(driverOptionsFor('insertMany')).toBe(INSERT_OPTIONS);
    expect(driverOptionsFor('findOneAndDelete')).toBe(FIND_AND_MODIFY_OPTIONS);
    // Nothing rather than a guess — the same rule the position resolver applies elsewhere.
    expect(driverOptionsFor('countDocuments')).toBeNull();
    expect(driverOptionsFor(null)).toBeNull();
  });

  it('the sandbox’s find-option names are a SUPERSET of the completed ones', () => {
    // The sandbox check only has to be right in one direction: a name missing from it risks a
    // genuine options bag being read as a pasted mongosh projection and refused. So it carries the
    // transport and BSON plumbing nobody would want completed, and must contain everything the
    // editor is willing to insert.
    for (const option of FIND_OPTIONS) expect(FIND_OPTION_NAMES.has(option.name)).toBe(true);
    expect(FIND_OPTION_NAMES.has('readPreference')).toBe(true);
    expect(FIND_OPTION_NAMES.size).toBeGreaterThan(FIND_OPTIONS.length);
  });

  it('does NOT treat a bare projection as an option, in either half', () => {
    // The whole point: `find(filter, { name: 1 })` is mongosh syntax that `dbProxy.ts` refuses.
    // A field name must not appear in the option list, or the editor would complete people into
    // the one spelling the sandbox rejects.
    for (const notAnOption of ['name', 'status', 'total', '_id']) {
      expect(FIND_OPTION_NAMES.has(notAnOption)).toBe(false);
      expect(names(FIND_OPTIONS)).not.toContain(notAnOption);
    }
  });
});
