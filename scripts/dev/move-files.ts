#!/usr/bin/env bun

/**
 * Moves files to new folders and rewrites every path that names them, so a folder split is one
 * mechanical commit. Then it proves the commit is mechanical.
 *
 * Usage:
 *   bun scripts/dev/move-files.ts <map.json> [--exceptions <json>] [--git] [--dry-run]
 *   bun scripts/dev/move-files.ts --check <base-rev>
 *
 * The map is JSON. `{ "<old path>": "<new path>" }` moves one file, or a folder and all it holds.
 * `{ "<folder>": { "<sub-folder>": ["<name>", …] } }` moves the named files of a folder into a
 * sub-folder; a name may leave out its extensions, so `stageBody` moves `stageBody.tsx` and
 * `stageBody.css`. `scripts/dev/moveFiles/moveMap.ts` has the details.
 *
 * A move:
 * - moves each file, creating its folder. Staging is left to the caller (`git add -A`); `--git`
 *   moves tracked files with `git mv` and stages each edited file.
 * - moves each test beside a moved file to the `__tests__/` of its subject's new folder. The
 *   subject is the file named by the longest dotted prefix of the test's name. Snapshots follow
 *   their test. `--exceptions` places the tests the rule does not decide, and the rest are listed.
 * - rewrites each module specifier whose target or importer moved, in its own style.
 * - rewrites each repo path written as text, and lists each one it could not place.
 *
 * `--dry-run` prints the plan and changes nothing. `--check <base-rev>` compares the revision with
 * the working tree and lists every change that is not a move or a rewritten path.
 *
 * Exits 1 on a map error, a file the tool must not touch, or a `--check` exception.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkMechanical } from './moveFiles/mechanicalCheck';
import { planMoves } from './moveFiles/moveMap';
import { applyMoves, listFiles, planEdits, reader } from './moveFiles/rewrite';
import { worldOf } from './moveFiles/specifiers';

const ROOT = join(import.meta.dir, '..', '..');

function section(title: string, lines: readonly string[]) {
  if (lines.length === 0) return;
  console.log(`\n${title} (${lines.length}):`);
  for (const line of lines) console.log(`  ${line}`);
}

/** The files the folder gate counts in each folder a move left or entered, after the move. */
function folderSizes(files: readonly string[], moves: ReadonlyMap<string, string>): string[] {
  const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
  const counted = (path: string) =>
    !/(^|\/)__(tests|snapshots)__\//.test(path) && !/(^|\/)[A-Z0-9_]+\.md$/.test(path);
  const touched = new Set([...moves].flatMap(([from, to]) => [folderOf(from), folderOf(to)]));
  const counts = new Map<string, number>();
  for (const file of files.map((path) => moves.get(path) ?? path)) {
    if (counted(file) && touched.has(folderOf(file))) {
      counts.set(folderOf(file), (counts.get(folderOf(file)) ?? 0) + 1);
    }
  }
  return [...touched]
    .filter((folder) => counts.has(folder))
    .sort()
    .map((folder) => `${folder}: ${counts.get(folder)}`);
}

function optionValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
  args.splice(at, 2);
  return value;
}

function main(argv: string[]): number {
  const args = [...argv];
  const base = optionValue(args, '--check');
  if (base !== undefined) {
    const result = checkMechanical(ROOT, base);
    console.log(`${result.renamed} files renamed, ${result.checked} files compared with ${base}.`);
    section('Changes that are not a move or a rewritten path', result.exceptions);
    section('Paths that name a moved file', result.dangling);
    const clean = result.exceptions.length === 0 && result.dangling.length === 0;
    console.log(clean ? '\nThe change is mechanical.' : '\nThe change is not mechanical.');
    return clean ? 0 : 1;
  }
  const exceptionsFile = optionValue(args, '--exceptions');
  const dryRun = args.includes('--dry-run');
  const git = args.includes('--git');
  const [mapFile, ...rest] = args.filter((arg) => !arg.startsWith('--'));
  const unknown = args.filter(
    (arg) => arg.startsWith('--') && !['--dry-run', '--git'].includes(arg)
  );
  if (mapFile === undefined || rest.length > 0 || unknown.length > 0) {
    console.error(
      'usage: move-files.ts <map.json> [--exceptions <json>] [--git] [--dry-run] | --check <base-rev>'
    );
    return 2;
  }
  const readText = reader(ROOT);
  const files = listFiles(ROOT);
  const map = JSON.parse(readFileSync(mapFile, 'utf8'));
  const exceptions = exceptionsFile ? JSON.parse(readFileSync(exceptionsFile, 'utf8')) : undefined;
  const moves = planMoves(worldOf(files), map, exceptions, readText);
  if (moves.problems.length > 0) {
    section('The map has errors', moves.problems);
    return 1;
  }
  const plan = planEdits(files, moves.moves, moves.folderMoves, readText);
  if (plan.frozen.length > 0) {
    section('Files the tool must not edit', plan.frozen);
    return 1;
  }
  const tests = moves.followed.size;
  const specifiers = [...plan.edits.values()].reduce((sum, edit) => sum + edit.specifiers, 0);
  const paths = [...plan.edits.values()].reduce((sum, edit) => sum + edit.paths, 0);
  if (dryRun) {
    section(
      'Moves',
      [...moves.moves].map(
        ([from, to]) => `${from} → ${to}${moves.followed.has(from) ? ' (follows)' : ''}`
      )
    );
    section(
      'Edits',
      [...plan.edits].map(
        ([from, edit]) => `${from}: ${edit.specifiers} specifiers, ${edit.paths} paths`
      )
    );
  } else {
    applyMoves(ROOT, moves.moves, plan, git);
  }
  console.log(
    `\n${dryRun ? 'Would move' : 'Moved'} ${moves.moves.size} files, ${tests} of them tests and snapshots that followed. ` +
      `${specifiers} specifiers and ${paths} paths in ${plan.edits.size} files.`
  );
  section('Tests no rule placed: add them to --exceptions, or leave them', moves.undecided);
  section('Paths the tool could not place: fix them by hand', plan.unplaced);
  section('Aliases that became relative paths', plan.fellBack);
  section('Moved files that build a path from their place', plan.climbs);
  section('Specifiers of a moved file that resolve to nothing, left as they are', plan.unresolved);
  section(
    'Files directly in each folder the move touched: lower or delete its entry in tests/rules/repo/folderSize.baseline.ts',
    folderSizes(files, moves.moves)
  );
  if (!dryRun) {
    console.log(
      git
        ? '\nThe moves and edits are staged.'
        : '\nStage the result with git add -A. Then run bunx biome check --write on the edited files, because a new path can change the import order.'
    );
  }
  return 0;
}

process.exit(main(process.argv.slice(2)));
