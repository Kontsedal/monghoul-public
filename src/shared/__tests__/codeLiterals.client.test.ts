import { collectionCall, stringLiteral } from '@shared/codeLiterals';
import { AWKWARD_NAMES } from '@tests/helpers/app/generatedCode';
import { describe, expect, it } from 'vitest';

/**
 * Names from the database as string literals in generated code: a literal evaluates to the name
 * itself, whatever characters the name holds.
 */

const BACKSLASH = String.fromCharCode(92);
const NAMES = [
  'users',
  "it's",
  "x').drop(); db.collection('x",
  `a${BACKSLASH}b`,
  `ends with ${BACKSLASH}`,
  'line\nbreak',
  'carriage\rreturn',
  'tab\tinside',
  `sep${String.fromCharCode(0x2028)}arator`,
  `para${String.fromCharCode(0x2029)}graph`,
  'double " quote',
  '`backtick` and ${brace}'
];

describe('stringLiteral', () => {
  it('evaluates to the name itself, for every character a name can hold', () => {
    for (const name of NAMES) {
      // biome-ignore lint/security/noGlobalEval: the case proves the literal evaluates to the name.
      expect(eval(stringLiteral(name))).toBe(name);
    }
  });

  it('keeps the single quotes of an ordinary name', () => {
    expect(stringLiteral('users')).toBe("'users'");
    expect(stringLiteral('double " quote')).toBe(`'double " quote'`);
  });

  it('writes a name with a quote, a backslash or a line break as a JSON string', () => {
    expect(stringLiteral("it's")).toBe(`"it's"`);
    expect(stringLiteral('line\nbreak')).toBe(JSON.stringify('line\nbreak'));
    expect(stringLiteral(`a${BACKSLASH}b`)).toBe(JSON.stringify(`a${BACKSLASH}b`));
  });
});

describe('collectionCall', () => {
  it('calls db.collection with the literal', () => {
    expect(collectionCall('users')).toBe("db.collection('users')");
    expect(collectionCall("it's")).toBe(`db.collection("it's")`);
  });
});

describe('stringLiteral, evaluated', () => {
  const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    '%s evaluates to the same name',
    (_label, name) => {
      expect(new Function(`return ${stringLiteral(name)}`)()).toBe(name);
    }
  );

  it('writes no raw line or paragraph separator, which an editor shows as a line break', () => {
    for (const name of AWKWARD_NAMES) expect(stringLiteral(name)).not.toMatch(/[\u2028\u2029]/);
  });

  it('writes no lone surrogate, which a save as UTF-8 would turn into another character', () => {
    for (const name of AWKWARD_NAMES) expect(stringLiteral(name)).not.toMatch(LONE_SURROGATE);
  });
});
