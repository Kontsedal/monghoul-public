import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { checkMechanical } from '../mechanicalCheck';
import { planMoves } from '../moveMap';
import { applyMoves, listFiles, planEdits, reader } from '../rewrite';
import { ALIASES, findSpecifiers, resolveSpecifier, worldOf, writeSpecifier } from '../specifiers';

const FEATURE = 'src/renderer/features/demo';

/** A small tree with one of each thing a move must carry. */
const TREE: Record<string, string> = {
  'src/renderer/utils/cn.ts': 'export const helper = () => 1;\n',
  [`${FEATURE}/index.tsx`]: [
    "import { codegen } from './pipelineCodegen';",
    "import { Body } from './stageBody';",
    "export const later = () => import('./stageBodyCheck');",
    'export const App = () => <Body value={codegen()} />;',
    ''
  ].join('\n'),
  [`${FEATURE}/pipelineCodegen.ts`]: [
    "import { helper } from '../../utils/cn';",
    "import type { Gone } from './gone';",
    '// Built from src/renderer/features/demo/stageBodyCheck.ts.',
    'export const codegen = () => helper();',
    ''
  ].join('\n'),
  [`${FEATURE}/stageBody.tsx`]: [
    "import { codegen } from '@renderer/features/demo/pipelineCodegen';",
    "import './stageBody.css';",
    "export const check = () => import('./stageBodyCheck');",
    'export const Body = (props: { value: number }) => <p>{props.value + codegen()}</p>;',
    ''
  ].join('\n'),
  [`${FEATURE}/stageBody.css`]: 'p { margin: 0; }\n',
  [`${FEATURE}/stageBodyCheck.ts`]: 'export const check = 1;\n',
  [`${FEATURE}/__tests__/pipelineCodegen.client.test.ts`]: [
    "import { codegen } from '../pipelineCodegen';",
    "vi.mock('@renderer/features/demo/stageBodyCheck', () => ({ check: 2 }));",
    'it("runs", () => expect(codegen()).toMatchSnapshot());',
    ''
  ].join('\n'),
  [`${FEATURE}/__tests__/__snapshots__/pipelineCodegen.client.test.ts.snap`]:
    'exports[`runs 1`] = `1`;\n',
  [`${FEATURE}/__tests__/stageBodyCheckWithoutEval.client.test.ts`]:
    "import { check } from '@renderer/features/demo/stageBodyCheck';\nit('is one', () => expect(check).toBe(1));\n",
  [`${FEATURE}/__tests__/index.client.test.tsx`]:
    "import { App } from '../index';\nit('renders', () => App);\n",
  [`${FEATURE}/__tests__/demoWorld.ts`]: "export { codegen } from '../pipelineCodegen';\n",
  '.wiki/flows/demo.md': [
    '---',
    'covers:',
    `  - ${FEATURE}/pipelineCodegen.ts @a4606f0632df`,
    `  - ${FEATURE}/ @b4606f0632df`,
    '---',
    'The code is in `demo/pipelineCodegen.ts`, and the body in `features/demo/stageBody.tsx`.',
    `See [the check](https://github.com/o/r/blob/main/${FEATURE}/stageBodyCheck.ts).`,
    ''
  ].join('\n'),
  'tests/rules/demo.unit.test.ts': [
    `const FILE = '${FEATURE}/stageBody.tsx';`,
    "const KEYS = ['features/demo/stageBodyCheck.ts'];",
    'export { FILE, KEYS };',
    ''
  ].join('\n'),
  'release-logs/1.0.0.md': `- A note on ${FEATURE}/pipelineCodegen.ts.\n`
};

const MAP = {
  [FEATURE]: { codegen: ['pipelineCodegen'], stageCard: ['stageBody', 'stageBodyCheck'] }
};
const EXCEPTIONS = { [FEATURE]: { stageCard: ['stageBodyCheckWithoutEval'] } };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const run = (root: string, args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' });

function plantTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'move-files-'));
  roots.push(root);
  for (const [path, text] of Object.entries(TREE)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  run(root, ['init', '-q']);
  run(root, ['add', '-A']);
  run(root, ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base']);
  return root;
}

function move(root: string, map: unknown, exceptions?: unknown) {
  const files = listFiles(root);
  const moves = planMoves(worldOf(files), map, exceptions, reader(root));
  const plan = planEdits(files, moves.moves, moves.folderMoves, reader(root));
  applyMoves(root, moves.moves, plan, false);
  return { moves, plan, read: (path: string) => readFileSync(join(root, path), 'utf8') };
}

describe('move-files', () => {
  it('moves the files, their tests and snapshots, and rewrites every path in its style', () => {
    const root = plantTree();
    const { moves, plan, read } = move(root, MAP, EXCEPTIONS);
    expect(moves.problems).toEqual([]);

    expect(read(`${FEATURE}/codegen/pipelineCodegen.ts`)).toContain("from '../../../utils/cn'");
    expect(plan.unresolved).toEqual([`${FEATURE}/pipelineCodegen.ts: ./gone`]);
    expect(read(`${FEATURE}/index.tsx`)).toContain("from './codegen/pipelineCodegen'");
    expect(read(`${FEATURE}/index.tsx`)).toContain("import('./stageCard/stageBodyCheck')");
    const body = read(`${FEATURE}/stageCard/stageBody.tsx`);
    expect(body).toContain("from '@renderer/features/demo/codegen/pipelineCodegen'");
    expect(body).toContain("import './stageBody.css'");
    expect(body).toContain("import('./stageBodyCheck')");
    expect(existsSync(join(root, `${FEATURE}/stageCard/stageBody.css`))).toBe(true);

    const test = read(`${FEATURE}/codegen/__tests__/pipelineCodegen.client.test.ts`);
    expect(test).toContain("from '../pipelineCodegen'");
    expect(test).toContain("vi.mock('@renderer/features/demo/stageCard/stageBodyCheck'");
    expect(
      existsSync(
        join(root, `${FEATURE}/codegen/__tests__/__snapshots__/pipelineCodegen.client.test.ts.snap`)
      )
    ).toBe(true);
    expect(
      read(`${FEATURE}/stageCard/__tests__/stageBodyCheckWithoutEval.client.test.ts`)
    ).toContain("from '@renderer/features/demo/stageCard/stageBodyCheck'");
    // The root's test stays, and its import is unchanged.
    expect(read(`${FEATURE}/__tests__/index.client.test.tsx`)).toContain("from '../index'");
    expect(read(`${FEATURE}/__tests__/demoWorld.ts`)).toContain(
      "from '../codegen/pipelineCodegen'"
    );
    expect(moves.undecided).toEqual([
      `${FEATURE}/__tests__/demoWorld.ts (most of its moved imports went to ${FEATURE}/codegen)`
    ]);

    const wiki = read('.wiki/flows/demo.md');
    expect(wiki).toContain(`  - ${FEATURE}/codegen/pipelineCodegen.ts @a4606f0632df`);
    expect(wiki).toContain(`  - ${FEATURE}/ @b4606f0632df`);
    expect(wiki).toContain('`features/demo/stageCard/stageBody.tsx`');
    expect(wiki).toContain(`blob/main/${FEATURE}/stageCard/stageBodyCheck.ts`);
    expect(plan.unplaced).toEqual([
      '.wiki/flows/demo.md:6: demo/pipelineCodegen.ts (a part of a moved path)'
    ]);
    expect(read(`${FEATURE}/codegen/pipelineCodegen.ts`)).toContain(
      'Built from src/renderer/features/demo/stageCard/stageBodyCheck.ts.'
    );
    expect(read('tests/rules/demo.unit.test.ts')).toContain(`'${FEATURE}/stageCard/stageBody.tsx'`);
    expect(read('tests/rules/demo.unit.test.ts')).toContain(
      "'features/demo/stageCard/stageBodyCheck.ts'"
    );
    expect(read('release-logs/1.0.0.md')).toBe(TREE['release-logs/1.0.0.md'] ?? '');
    expect(existsSync(join(root, `${FEATURE}/pipelineCodegen.ts`))).toBe(false);
  });

  it('proves the move mechanical, and catches an edit that is not', () => {
    const root = plantTree();
    move(root, MAP, EXCEPTIONS);
    run(root, ['add', '-A']);
    const clean = checkMechanical(root, 'HEAD');
    expect(clean.exceptions).toEqual([]);
    expect(clean.dangling).toEqual([]);
    expect(clean.renamed).toBe(7);

    writeFileSync(
      join(root, `${FEATURE}/stageCard/stageBodyCheck.ts`),
      'export const check = 2;\n'
    );
    writeFileSync(join(root, 'docs.md'), `Read ${FEATURE}/stageBody.tsx.\n`);
    run(root, ['add', '-A']);
    const dirty = checkMechanical(root, 'HEAD');
    expect(dirty.exceptions).toEqual([
      `docs.md: added`,
      `${FEATURE}/stageBodyCheck.ts → ${FEATURE}/stageCard/stageBodyCheck.ts: the code changed beyond its paths`
    ]);
    expect(dirty.dangling).toEqual([`docs.md:1: ${FEATURE}/stageBody.tsx`]);
  });

  it('reports a file that is not added, and a reordered or rewrapped import is still mechanical', () => {
    const root = plantTree();
    move(root, MAP, EXCEPTIONS);
    run(root, ['add', '-A']);
    const index = join(root, `${FEATURE}/index.tsx`);
    const lines = readFileSync(index, 'utf8').split('\n');
    const wrapped = (lines[1] ?? '').replace('{ Body }', '{\n  Body\n}');
    writeFileSync(index, [wrapped, lines[0], ...lines.slice(2)].join('\n'));
    writeFileSync(join(root, 'stray.ts'), '');
    const result = checkMechanical(root, 'HEAD');
    expect(result.exceptions).toEqual(['stray.ts: not added to git; run git add -A first']);
  });

  it('moves a whole folder, and names a map error', () => {
    const root = plantTree();
    const files = listFiles(root);
    const whole = planMoves(
      worldOf(files),
      { [FEATURE]: 'src/renderer/features/other' },
      undefined,
      reader(root)
    );
    expect(whole.problems).toEqual([]);
    expect(whole.moves.get(`${FEATURE}/__tests__/demoWorld.ts`)).toBe(
      'src/renderer/features/other/__tests__/demoWorld.ts'
    );
    const plan = planEdits(files, whole.moves, whole.folderMoves, reader(root));
    expect(plan.edits.get('.wiki/flows/demo.md')?.text).toContain(
      '  - src/renderer/features/other/ @b4606f0632df'
    );

    const wrong = planMoves(
      worldOf(files),
      { [FEATURE]: { codegen: ['nothing'] } },
      undefined,
      reader(root)
    );
    expect(wrong.problems).toEqual([`${FEATURE}/nothing: no file has this name`]);
    const onto = planMoves(
      worldOf(files),
      { [`${FEATURE}/stageBody.css`]: 'src/renderer/utils/cn.ts' },
      undefined,
      reader(root)
    );
    expect(onto.problems).toEqual([
      `${FEATURE}/stageBody.css → src/renderer/utils/cn.ts: a file is there`
    ]);
  });

  it('refuses to edit a file it must never touch', () => {
    const root = plantTree();
    mkdirSync(join(root, 'tests/helpers'), { recursive: true });
    writeFileSync(
      join(root, 'tests/helpers/v1Launch.ts'),
      "import '../../src/renderer/utils/cn';\n"
    );
    const files = listFiles(root);
    const moves = planMoves(
      worldOf(files),
      { 'src/renderer/utils/cn.ts': 'src/renderer/cn.ts' },
      undefined,
      reader(root)
    );
    const plan = planEdits(files, moves.moves, moves.folderMoves, reader(root));
    expect(plan.frozen).toEqual([
      'tests/helpers/v1Launch.ts: imports src/renderer/utils/cn.ts, which moves'
    ]);
  });
});

describe('specifiers', () => {
  it('finds every kind of specifier', () => {
    const text = [
      '/// <reference path="./wasmAsset.d.ts" />',
      "import a from './a';",
      "export * from '@shared/b';",
      "type T = typeof import('./c');",
      "const d = await vi.importActual<typeof import('./d')>('./d');",
      "mock.module('./e', () => ({}));",
      "const w = new URL('./f.ts', import.meta.url);",
      "const root = join(import.meta.dir, '../..');",
      "const pkg = require('node:fs');",
      'const g = import(`./g`);',
      ''
    ].join('\n');
    const found = findSpecifiers('x.ts', text).map((each) => `${each.kind}:${each.value}`);
    expect(found).toEqual([
      'reference:./wasmAsset.d.ts',
      'import:./a',
      'import:@shared/b',
      'type:./c',
      'type:./d',
      'call:./d',
      'call:./e',
      'url:./f.ts',
      'climb:../..',
      'call:node:fs',
      'import:./g'
    ]);
    for (const each of findSpecifiers('x.ts', text))
      expect(text.slice(each.start, each.end)).toBe(each.value);
  });

  it('resolves the extension-less, index and alias forms and writes each back in its style', () => {
    const world = worldOf(['src/a/b.ts', 'src/a/grid/index.tsx', 'src/shared/c.ts', 'src/x/y.css']);
    const index = resolveSpecifier(world, 'src/a/b.ts', './grid');
    expect(index?.form).toBe('index');
    expect(writeSpecifier(index!, 'src/a/part/grid/index.tsx', 'src/a/b.ts').value).toBe(
      './part/grid'
    );
    const alias = resolveSpecifier(world, 'src/a/b.ts', '@shared/c');
    expect(writeSpecifier(alias!, 'src/shared/sql/c.ts', 'src/a/b.ts').value).toBe('@shared/sql/c');
    const css = resolveSpecifier(world, 'src/a/b.ts', '../x/y.css?inline');
    expect(writeSpecifier(css!, 'src/x/z/y.css', 'src/a/deep/b.ts').value).toBe(
      '../../x/z/y.css?inline'
    );
    expect(resolveSpecifier(world, 'src/a/b.ts', 'react')).toBeUndefined();
  });

  it('knows the aliases that tsconfig.web.json declares', () => {
    const config = readFileSync(join(REPO_ROOT, 'tsconfig.web.json'), 'utf8');
    const declared = Object.fromEntries(
      [...config.matchAll(/"(@\w+\/)\*":\s*\["\.\/([^"*]+)\*"\]/g)].map((match) => [
        match[1],
        match[2]
      ])
    );
    expect(declared).toEqual(ALIASES);
  });
});
