/**
 * Reads the licence field of a package and picks the licences the app takes it under.
 *
 * For an `OR` choice the generator takes the first permissive licence in `PREFERENCE`. For an
 * `AND` it keeps every part. The old `MIT/Apache-2.0` form means `OR`.
 */

/** The order the generator takes a licence from an `OR` choice. */
const PREFERENCE = [
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Zlib',
  'MIT-0',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Unicode-3.0',
  'MPL-2.0'
];

/**
 * The licences the app may ship. A package under any other licence fails the generator, so a
 * new copyleft dependency cannot arrive unseen.
 */
export const ALLOWED = new Set([
  ...PREFERENCE,
  'Python-2.0',
  'CC-BY-4.0',
  'OFL-1.1',
  'BSL-1.0',
  'Unicode-DFS-2016'
]);

type Node = { kind: 'id'; id: string } | { kind: 'and' | 'or'; parts: Node[] };

function tokenize(expression: string): string[] {
  return expression
    .replace(/\s*\/\s*/g, ' OR ')
    .replace(/([()])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean);
}

function parse(tokens: string[]): Node {
  let at = 0;
  const peek = () => tokens[at];
  const next = () => tokens[at++];
  const primary = (): Node => {
    const token = next();
    if (token === undefined) throw new Error('licence expression ends early');
    if (token === '(') {
      const inner = orExpr();
      if (next() !== ')') throw new Error('licence expression has no closing bracket');
      return inner;
    }
    const id = token.replace(/\+$/, '');
    if (peek()?.toUpperCase() !== 'WITH') return { kind: 'id', id };
    next();
    return { kind: 'id', id: `${id} WITH ${next() ?? ''}` };
  };
  const andExpr = (): Node => {
    const parts = [primary()];
    while (peek()?.toUpperCase() === 'AND') {
      next();
      parts.push(primary());
    }
    return parts.length === 1 ? (parts[0] as Node) : { kind: 'and', parts };
  };
  const orExpr = (): Node => {
    const parts = [andExpr()];
    while (peek()?.toUpperCase() === 'OR') {
      next();
      parts.push(andExpr());
    }
    return parts.length === 1 ? (parts[0] as Node) : { kind: 'or', parts };
  };
  const tree = orExpr();
  if (at !== tokens.length) throw new Error(`licence expression has extra text: ${tokens[at]}`);
  return tree;
}

/** The licence id without its `WITH` exception. */
export function baseId(id: string): string {
  return id.split(' WITH ')[0] as string;
}

function rank(ids: string[], shipped: ReadonlySet<string>): number {
  const at = (id: string) => PREFERENCE.indexOf(id);
  const order = Math.max(
    ...ids.map((id) => (at(id) >= 0 ? at(id) : 99 + (id === baseId(id) ? 0 : 1)))
  );
  return ids.every((id) => shipped.has(baseId(id))) ? order : 1000 + order;
}

function choose(node: Node, shipped: ReadonlySet<string>): string[] {
  if (node.kind === 'id') return [node.id];
  if (node.kind === 'and') return [...new Set(node.parts.flatMap((part) => choose(part, shipped)))];
  const options = node.parts.map((part) => choose(part, shipped));
  return options.reduce((best, option) =>
    rank(option, shipped) < rank(best, shipped) ? option : best
  );
}

/**
 * The licence ids the app takes a package under, from its SPDX expression. From an `OR` choice it
 * takes an option whose text the package ships (`shipped`) before one it does not.
 */
export function chooseLicenses(
  expression: string,
  shipped: ReadonlySet<string> = new Set()
): string[] {
  const tokens = tokenize(expression);
  return tokens.length === 0 ? [] : choose(parse(tokens), shipped);
}

/** Phrases that name a licence text. The first match wins, so the narrow ones come first. */
const FINGERPRINTS: readonly [string, RegExp][] = [
  ['Apache-2.0', /Apache License,?\s+Version 2\.0/i],
  ['MPL-2.0', /Mozilla Public License,? (Version|v\.?) ?2\.0/i],
  ['CC0-1.0', /CC0 1\.0 Universal/i],
  ['Unlicense', /free and unencumbered software released into the public domain/i],
  ['BSD-3-Clause', /Neither the name of|names of (its|the) contributors may be used/i],
  ['BSD-2-Clause', /Redistribution and use in source and binary forms/i],
  ['Unicode-3.0', /UNICODE LICENSE V3|UNICODE, INC\. LICENSE AGREEMENT/i],
  ['Zlib', /This notice may not be removed or altered from any source distribution/i],
  ['OFL-1.1', /SIL OPEN FONT LICENSE/i],
  ['MIT-0', /Permission is hereby granted, free of charge(?![\s\S]*shall\s+be\s+included)/i],
  ['MIT', /Permission is hereby granted, free of charge/i],
  [
    '0BSD',
    /Permission to use, copy, modify, and\/or distribute this software for any\s+purpose with or without fee is hereby granted\.\s/i
  ],
  ['ISC', /Permission to use, copy, modify,? and\/?o?r? distribute this software/i]
];

/** The licence a text holds, by its wording, or null. */
export function detectLicense(text: string): string | null {
  return FINGERPRINTS.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** Exceptions that only add permissions to the licence they follow. */
const ALLOWED_EXCEPTIONS = new Set(['LLVM-exception']);

/** The chosen ids that `ALLOWED` does not hold. */
export function disallowed(ids: string[]): string[] {
  return ids.filter((id) => {
    const [base, exception] = id.split(' WITH ');
    return (
      !ALLOWED.has(base as string) ||
      (exception !== undefined && !ALLOWED_EXCEPTIONS.has(exception))
    );
  });
}
