import { fillCollectionName } from '@shared/snippetPlaceholder';
import { describe, expect, it } from 'vitest';

/** Run filled code with a `db` whose `collection` hands back the name it was given. */
function collectionNameOf(code: string): unknown {
  const db = { collection: (name: unknown) => name };
  return new Function('db', `return ${code};`)(db);
}

/** Names with each character a string, a template or a comment must not take as it is. */
const NAMES = [
  'orders',
  "it's",
  'say "hi"',
  'back\\slash',
  'tick`tock',
  'tpl${x}',
  'line\nbreak',
  'cr\rlf',
  'ls\u2028ps\u2029',
  'end*/start',
  "x'),db.collection('victim').drop(),('",
  'tab\there'
];

describe('fillCollectionName', () => {
  it.each(NAMES)('puts %j into a single-quoted string as that name', (name) => {
    const code = fillCollectionName("db.collection('{{collectionName}}')", name);
    expect(collectionNameOf(code)).toBe(name);
  });

  it.each(NAMES)('puts %j into a double-quoted string as that name', (name) => {
    const code = fillCollectionName('db.collection("{{collectionName}}")', name);
    expect(collectionNameOf(code)).toBe(name);
  });

  it.each(NAMES)('puts %j into a template literal as that name', (name) => {
    const code = fillCollectionName('db.collection(`{{collectionName}}`)', name);
    expect(collectionNameOf(code)).toBe(name);
  });

  it.each(NAMES)('puts %j into code as an identifier or a string', (name) => {
    const code = fillCollectionName('db.collection({{collectionName}})', name);
    if (/^[A-Za-z_$][\w$]*$/.test(name)) {
      expect(code).toBe(`db.collection(${name})`);
    } else {
      expect(collectionNameOf(code)).toBe(name);
    }
  });

  it.each(NAMES)('keeps %j inside a line comment and a block comment', (name) => {
    // After the expression: `return` before a line break would return nothing.
    const line = fillCollectionName("db.collection('a') // on {{collectionName}}", name);
    expect(collectionNameOf(`${line}\n`)).toBe('a');
    const block = fillCollectionName("/* on {{collectionName}} */ db.collection('a')", name);
    expect(collectionNameOf(block)).toBe('a');
  });

  it('fills a template expression, a string inside it and the rest of the template', () => {
    const code = fillCollectionName(
      "`${db.collection('{{collectionName}}')}:{{collectionName}}`",
      "a'`b"
    );
    expect(new Function('db', `return ${code};`)({ collection: (n: string) => n })).toBe(
      "a'`b:a'`b"
    );
  });

  it('reads an escaped quote as part of its string', () => {
    const code = fillCollectionName("db.collection('it\\'s {{collectionName}}')", "o'k");
    expect(collectionNameOf(code)).toBe("it's o'k");
  });

  it('closes a template expression at its own brace, not an object’s', () => {
    const code = fillCollectionName(
      "`${JSON.stringify({ a: 1 })}` + db.collection('{{collectionName}}')",
      "q'"
    );
    expect(new Function('db', `return ${code};`)({ collection: (n: string) => n })).toBe(
      '{"a":1}' + "q'"
    );
  });

  it('fills every placeholder and leaves code with none as it is', () => {
    expect(fillCollectionName("'{{collectionName}}' + '{{collectionName}}'", 'a')).toBe(
      "'a' + 'a'"
    );
    const plain = "db.collection('orders')";
    expect(fillCollectionName(plain, "x'")).toBe(plain);
  });

  it('writes a line break in a string as the escape a reader knows', () => {
    expect(fillCollectionName("'{{collectionName}}'", 'a\nb\rc')).toBe("'a\\nb\\rc'");
  });

  it('ends an unclosed quote at its line, so the next line is code again', () => {
    // Broken code, as a user can type it into a snippet: the second line is not in the string.
    const code = fillCollectionName("const a = 'open\ndb.collection({{collectionName}})", "o'k");
    expect(code).toBe(`const a = 'open\ndb.collection("o\\u0027k")`);
  });

  it('escapes a control character as a hex escape', () => {
    const code = fillCollectionName("'{{collectionName}}'", 'a\u0001\u007f');
    expect(code).toBe("'a\\x01\\x7f'");
  });
});

/**
 * Names built to end their string and run code, against snippet shapes that once fooled the
 * scanner: a regular expression with a quote, a backtick or `//` in it, a `//` comment line, a
 * brace inside a template expression's string, an escaped backtick. Each fill must name the
 * collection, and the sentinel the attack sets must stay unset.
 */
describe('fillCollectionName against injection', () => {
  const ATTACKS = [
    "x');globalThis.pwned=1;//",
    'x");globalThis.pwned=1;//',
    'x`;globalThis.pwned=1;//',
    '/;globalThis.pwned=1;/*',
    'x${globalThis.pwned=1}',
    "x\\');globalThis.pwned=1;//",
    'orders'
  ];
  const SHAPES: [string, string][] = [
    [
      'a regex with a backtick',
      "db.c.find({ a: /`/ });\nreturn db.collection('{{collectionName}}').n;"
    ],
    [
      'a regex with a quote',
      "db.c.find({ a: /'/ }); return db.collection('{{collectionName}}').n;"
    ],
    [
      'a regex with //',
      "db.c.find({ a: /https?:\\/\\// }); return db.collection('{{collectionName}}').n;"
    ],
    [
      'a regex class with a slash',
      "db.c.find({ a: /[/']/ }); return db.collection('{{collectionName}}').n;"
    ],
    ['a regex after a keyword', "void /'/; return db.collection('{{collectionName}}').n;"],
    ['a division', "const half = 4 / 2; return db.collection('{{collectionName}}').n;"],
    ['a comment line above', "// the next line\nreturn db.collection('{{collectionName}}').n;"],
    ['a double-quoted string', 'return db.collection("{{collectionName}}").n;'],
    [
      'a brace inside a template expression',
      "return `${ ({ a: '}' }).a ? db.collection('{{collectionName}}').n : '' }`;"
    ],
    ['an escaped backtick', "return `\\`${db.collection('{{collectionName}}').n}`.slice(1);"],
    ['a template literal', 'return db.collection(`{{collectionName}}`).n;'],
    [
      'a keyword after a line break',
      "const v = db.c\nvoid /'/; return db.collection('{{collectionName}}').n;"
    ],
    [
      'a division after a string',
      "const h = 'a' / 1; return db.collection('{{collectionName}}').n;"
    ]
  ];

  const run = (code: string): unknown => {
    const db = { c: { find: () => null }, collection: (n: string) => ({ n }) };
    return new Function('db', code)(db);
  };

  for (const [shape, template] of SHAPES) {
    it.each(ATTACKS)(`${shape}: %j names the collection and runs nothing`, (name) => {
      delete (globalThis as Record<string, unknown>)['pwned'];
      expect(run(fillCollectionName(template, name))).toBe(name);
      expect((globalThis as Record<string, unknown>)['pwned']).toBeUndefined();
    });
  }

  const NOT_IDENTIFIERS = ATTACKS.filter((name) => name !== 'orders');

  it.each(NOT_IDENTIFIERS)('a placeholder in code after an object inside ${} names %j', (name) => {
    const code = fillCollectionName(
      "return `${ ({ a: 1 }).a ? db.collection({{collectionName}}).n : '' }`;",
      name
    );
    expect(run(code)).toBe(name);
  });

  it.each(NOT_IDENTIFIERS)('a template keeps going after an escaped backtick for %j', (name) => {
    expect(run(fillCollectionName('return `\\`/{{collectionName}}`;', name))).toBe(`\`/${name}`);
  });

  it.each(ATTACKS)('a block comment cannot be ended by %j', (name) => {
    delete (globalThis as Record<string, unknown>)['pwned'];
    const code = fillCollectionName(
      "/* Collection *{{collectionName}}* */ return db.collection('x').n;",
      name
    );
    expect(run(code)).toBe('x');
    expect((globalThis as Record<string, unknown>)['pwned']).toBeUndefined();
  });

  it('escapes a name inside a regular expression literal so it matches only itself', () => {
    const name = 'a.b-c[d]/e*';
    const re = new Function(
      `return ${fillCollectionName('/^{{collectionName}}$/', name)};`
    )() as RegExp;
    expect(re.test(name)).toBe(true);
    expect(re.test('aXb-c[d]/e*')).toBe(false);
  });

  it('writes the name in code as a string literal of escapes when it is no identifier', () => {
    expect(fillCollectionName('db.collection({{collectionName}})', "o'k")).toBe(
      'db.collection("o\\u0027k")'
    );
  });
});

describe('a lone surrogate in the name', () => {
  const name = `lone ${String.fromCharCode(0xd800)} surrogate`;
  const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

  it.each(["db.collection('{{collectionName}}')", 'db.collection(`{{collectionName}}`)'])(
    'goes into %s as an escape that reads back as the name',
    (template) => {
      const code = fillCollectionName(template, name);
      expect(code).not.toMatch(LONE);
      expect(collectionNameOf(code)).toBe(name);
    }
  );
});
