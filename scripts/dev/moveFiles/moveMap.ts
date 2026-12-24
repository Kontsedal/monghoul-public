import { posix } from 'node:path';
import { folderOf } from './pathText';
import { CODE_FILE, findSpecifiers, resolveSpecifier, type World } from './specifiers';

/**
 * The map of moves, and the tests that follow their subjects.
 *
 * A map is JSON in one of two forms, and one file may mix them:
 * - `{ "<old path>": "<new path>" }`: one file, or a folder and everything under it.
 * - `{ "<folder>": { "<sub-folder>": ["<name>", …] } }`: each named file of the folder moves into
 *   the sub-folder. A name is a file name, or a name without its extensions: `stageBody` moves
 *   `stageBody.tsx` and `stageBody.css`, and `aggregationBuilder.view` moves
 *   `aggregationBuilder.view.tsx`.
 *
 * The exceptions map has the same two forms, for the tests the rule does not place. In the second
 * form a name is a test's name before its kind (`providerQuery.gridPayload`) or a helper's file
 * name, both read from the folder's `__tests__/`, and `"."` keeps a test where it is.
 */

/** The parts of a name after the name itself that a file may carry: extensions and test kinds. */
const SUFFIXES = new Set(
  'ts tsx js jsx mjs cjs mts cts d css json md snap unit client integration test svg png'.split(' ')
);

const TEST_NAME = /\.(client\.integration|unit|client|integration)\.test\.(tsx?)$/;

export interface MovePlan {
  /** Every move, the tests and snapshots that follow included. */
  moves: Map<string, string>;
  /** Each folder that moves whole. */
  folderMoves: Map<string, string>;
  /** The tests and snapshots the rule or the exceptions moved, old path to new. */
  followed: Map<string, string>;
  /** The files of a `__tests__` folder beside a moved file that no rule placed. */
  undecided: string[];
  /** Map errors: a name that matches nothing, a move onto a file that exists. */
  problems: string[];
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function matches(file: string, name: string): boolean {
  if (file === name) return true;
  if (!file.startsWith(`${name}.`)) return false;
  return file
    .slice(name.length + 1)
    .split('.')
    .every((part) => SUFFIXES.has(part));
}

/** The files directly in a folder, by name. */
function filesIn(world: World, folder: string): string[] {
  const prefix = folder === '' ? '' : `${folder}/`;
  return [...world.files].filter(
    (file) => file.startsWith(prefix) && !file.slice(prefix.length).includes('/')
  );
}

/**
 * The moves a map names. `tests` reads the grouped form's names from each folder's `__tests__/`.
 * A move that leaves a file in place is kept in `stay`.
 */
function readMap(
  json: unknown,
  world: World,
  tests: boolean
): {
  moves: Map<string, string>;
  folders: Map<string, string>;
  stay: Set<string>;
  problems: string[];
} {
  const moves = new Map<string, string>();
  const folders = new Map<string, string>();
  const stay = new Set<string>();
  const problems: string[] = [];
  const put = (from: string, to: string) => {
    if (from === to) stay.add(from);
    else if (moves.has(from)) problems.push(`${from}: named twice`);
    else moves.set(from, to);
  };
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { moves, folders, stay, problems: ['the map is not a JSON object'] };
  }
  for (const [key, value] of Object.entries(json)) {
    const from = key.replace(/\/$/, '');
    if (typeof value === 'string') {
      const to = value.replace(/\/$/, '');
      if (world.files.has(from)) put(from, to);
      else if (world.folders.has(from)) {
        folders.set(from, to);
        for (const file of world.files)
          if (file.startsWith(`${from}/`)) put(file, to + file.slice(from.length));
      } else problems.push(`${key}: no such file or folder`);
      continue;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      problems.push(`${key}: give a path, or sub-folders with their lists of names`);
      continue;
    }
    const source = tests ? `${from}/__tests__` : from;
    const candidates = filesIn(world, source);
    for (const [sub, list] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(list)) {
        problems.push(`${key} → ${sub}: give a list of names`);
        continue;
      }
      const target = sub === '.' ? from : posix.join(from, sub);
      for (const name of list) {
        const found = candidates.filter((file) => matches(baseName(file), String(name)));
        if (found.length === 0) problems.push(`${source}/${name}: no file has this name`);
        for (const file of found) {
          put(
            file,
            tests ? `${target}/__tests__/${baseName(file)}` : `${target}/${baseName(file)}`
          );
        }
      }
    }
  }
  return { moves, folders, stay, problems };
}

/** A file's name without its last extension, or without `.d.ts`. */
const stemOf = (name: string) => name.replace(/\.d\.ts$|\.[^.]+$/, '');

/**
 * The plan: the map's moves, the exceptions, and each test beside a moved file placed by the rule.
 * A test's subject is the file in the test's parent folder named by the longest dotted prefix of
 * the test's name. The test goes to the `__tests__/` of the folder its subject moves to, and its
 * snapshots go with it.
 */
export function planMoves(
  world: World,
  map: unknown,
  exceptions: unknown,
  readText: (path: string) => string
): MovePlan {
  const main = readMap(map, world, false);
  const extra = exceptions === undefined ? undefined : readMap(exceptions, world, true);
  const moves = new Map(main.moves);
  const problems = [...main.problems, ...(extra?.problems ?? [])];
  for (const [from, to] of extra?.moves ?? []) {
    if (moves.has(from)) problems.push(`${from}: in the map and in the exceptions`);
    moves.set(from, to);
  }
  const decided = new Set([...(extra?.stay ?? []), ...moves.keys()]);
  const followed = new Map<string, string>();
  const undecided: string[] = [];
  const folders = new Set(
    [...main.moves.keys()].filter((file) => !file.includes('/__tests__/')).map(folderOf)
  );
  for (const folder of folders) {
    const testFolder = folder === '' ? '__tests__' : `${folder}/__tests__`;
    const subjects = filesIn(world, folder);
    for (const test of filesIn(world, testFolder)) {
      if (decided.has(test)) continue;
      const name = baseName(test);
      const kind = TEST_NAME.exec(name);
      const parts = kind ? name.slice(0, kind.index).split('.') : [];
      let placed = false;
      for (let length = parts.length; length > 0 && !placed; length--) {
        const prefix = parts.slice(0, length).join('.');
        const named = subjects.filter((file) => stemOf(baseName(file)) === prefix);
        if (named.length === 0) continue;
        placed = true;
        const subject = named.find((file) => CODE_FILE.test(file)) ?? named[0] ?? '';
        const to = moves.get(subject);
        if (to !== undefined && folderOf(to) !== folder) {
          followed.set(test, `${folderOf(to)}/__tests__/${name}`);
        }
      }
      // A test with no subject by name that imports no moved file stays with what it imports.
      const hint = placed ? undefined : suggestion(world, test, moves, readText);
      if (hint !== undefined) undecided.push(`${test}${hint}`);
    }
  }
  for (const [from, to] of followed) moves.set(from, to);
  for (const [from, to] of extra?.moves ?? []) followed.set(from, to);
  for (const [from, to] of [...moves]) {
    if (!TEST_NAME.test(from)) continue;
    const snapshots = `${folderOf(from)}/__snapshots__/${baseName(from)}.`;
    for (const file of world.files) {
      if (file.startsWith(snapshots) && !moves.has(file)) {
        const snapshot = `${folderOf(to)}/__snapshots__/${baseName(file)}`;
        moves.set(file, snapshot);
        followed.set(file, snapshot);
      }
    }
  }
  const targets = new Map<string, string>();
  for (const [from, to] of moves) {
    if (world.files.has(to) && !moves.has(to)) problems.push(`${from} → ${to}: a file is there`);
    const other = targets.get(to);
    if (other !== undefined) problems.push(`${from} and ${other} both move to ${to}`);
    targets.set(to, from);
  }
  return { moves, folderMoves: main.folders, followed, undecided: undecided.sort(), problems };
}

/**
 * Where most of a test's moved imports went, as a hint for the exceptions map. Nothing when the
 * test imports no moved file, and `''` when it cannot be read as code.
 */
function suggestion(
  world: World,
  test: string,
  moves: ReadonlyMap<string, string>,
  readText: (path: string) => string
): string | undefined {
  if (!CODE_FILE.test(test)) return '';
  const counts = new Map<string, number>();
  try {
    for (const specifier of findSpecifiers(test, readText(test))) {
      const target = resolveSpecifier(world, test, specifier.value);
      const to = target && moves.get(target.path);
      if (to !== undefined) counts.set(folderOf(to), (counts.get(folderOf(to)) ?? 0) + 1);
    }
  } catch {
    return '';
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return undefined;
  const [first, second] = ranked;
  if (second && second[1] === first?.[1])
    return ` (its imports went to ${first[0]} and ${second[0]} equally)`;
  return ` (most of its moved imports went to ${first?.[0]})`;
}
