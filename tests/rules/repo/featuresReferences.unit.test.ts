import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURES_FILES } from '@tests/helpers/featuresFiles';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The feature specification is `FEATURES.md` and the files of `docs/features/`. Its section numbers
 * run through all of them, so `§5.6` and `§21.6` each name one heading. The text around it points
 * into it by section number and by heading anchor (`FEATURES.md#14-write-protection`). A renumbered
 * or renamed heading leaves those pointers aimed at nothing, and no other check reads them. This one
 * reads every § inside the specification, and every § and anchor on a line of a tracked Markdown or
 * TypeScript file that names one of its files, and asks that each one names a heading that exists.
 */

const ROOT = REPO_ROOT;
const SPECIFICATION = new Map(
  FEATURES_FILES.map((file) => [file, readFileSync(join(ROOT, file), 'utf8')] as const)
);

/** A line that names a file of the specification, with the heading anchor when it has one. */
const POINTER = /(FEATURES|features\/[a-z-]+)\.md(?:#([\w.-]+))?/g;

/** The section numbers of the numbered headings, such as `5` and `5.6`. */
function sectionNumbers(text: string): Set<string> {
  const numbers = new Set<string>();
  for (const match of text.matchAll(/^#{1,4} (\d+(?:\.\d+)?)\.? /gm)) {
    if (match[1] !== undefined) numbers.add(match[1]);
  }
  return numbers;
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces as hyphens. */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\- ]/gu, '')
    .replaceAll(' ', '-');
}

function anchors(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(/^#{1,6} (.+)$/gm)) {
    if (match[1] !== undefined) found.add(anchorOf(match[1]));
  }
  return found;
}

/** Each `§N` or `§N.M` in `text` that names no heading of `numbers`, with its line. */
function brokenSections(text: string, numbers: Set<string>, file: string): string[] {
  const broken: string[] = [];
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/§\s?(\d+(?:\.\d+)?)/g)) {
      if (match[1] !== undefined && !numbers.has(match[1])) {
        broken.push(`${file}:${index + 1}: §${match[1]}`);
      }
    }
  });
  return broken;
}

function trackedFiles(): string[] {
  const listed = Bun.spawnSync(['git', 'ls-files', '*.md', '*.ts', '*.tsx', '*.mjs'], {
    cwd: ROOT
  });
  return listed.stdout
    .toString()
    .split('\n')
    .filter(
      (file) => file !== '' && !FEATURES_FILES.includes(file) && !file.startsWith('release-logs/')
    );
}

describe('references into the feature specification', () => {
  const numbers = new Set([...SPECIFICATION.values()].flatMap((text) => [...sectionNumbers(text)]));
  const anchorsOf = new Map(
    [...SPECIFICATION].map(([file, text]) => [file, anchors(text)] as const)
  );

  it('every section reference inside the specification names a heading', () => {
    const broken = [...SPECIFICATION].flatMap(([file, text]) =>
      brokenSections(text, numbers, file)
    );
    expect(broken).toEqual([]);
  });

  it('a sub-section number names one heading, in one file', () => {
    const seen = [...SPECIFICATION.values()].flatMap((text) =>
      [...text.matchAll(/^#{2,4} (\d+\.\d+) /gm)].map((match) => match[1])
    );
    expect(seen.filter((number, index) => seen.indexOf(number) !== index)).toEqual([]);
  });

  it('every reference on a line that names a file of the specification resolves', () => {
    const broken: string[] = [];
    for (const file of trackedFiles()) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      text.split('\n').forEach((line, index) => {
        const pointers = [...line.matchAll(POINTER)];
        if (pointers.length === 0) return;
        broken.push(...brokenSections(line, numbers, `${file}:${index + 1}`));
        for (const [, name, anchor] of pointers) {
          const target = name === 'FEATURES' ? 'FEATURES.md' : `docs/${name}.md`;
          if (anchor !== undefined && !anchorsOf.get(target)?.has(anchor)) {
            broken.push(`${file}:${index + 1}: ${target}#${anchor}`);
          }
        }
      });
    }
    expect(broken).toEqual([]);
  });

  it('the readers find a missing section and a missing anchor', () => {
    expect(numbers.has('5.6')).toBe(true);
    expect(numbers.has('21.6')).toBe(true);
    expect(brokenSections('See §5.6 and §99.1.', numbers, 'x')).toEqual(['x:1: §99.1']);
    expect(anchorsOf.get('FEATURES.md')?.has('14-write-protection')).toBe(true);
    expect(anchorsOf.get('FEATURES.md')?.has('22-sqlite')).toBe(true);
    expect(anchorsOf.get('docs/features/sqlite.md')?.has('224-writes-and-grid-edits')).toBe(true);
    expect(anchorOf('8. Import, export, and copy')).toBe('8-import-export-and-copy');
  });
});
