import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * A test file names its kind, and the kind picks the runner: `bun test` runs `.unit` and
 * `.integration`, Vitest runs `.client` and `.client.integration`. `bunfig.toml` keeps the two
 * Vitest kinds away from `bun test`, so a test with no kind would run under the wrong runner.
 * A test under `src/`, `scripts/` or `.storybook/` sits in a `__tests__/` folder beside its subject,
 * so every walker of the source can leave the tests out by that one folder name.
 */
const KIND = /\.(client\.integration|unit|client|integration)\.test\.(tsx?)$/;
const COLOCATED_ROOTS = /^(src|scripts|\.storybook)\//;

function namingProblems(paths: readonly string[]): string[] {
  const problems: string[] = [];
  for (const path of paths) {
    if (!/\.test\.tsx?$/.test(path)) continue;
    const kind = KIND.exec(path);
    if (!kind) {
      problems.push(
        `${path}: name the kind, one of .unit, .client, .integration, .client.integration`
      );
      continue;
    }
    if (kind[2] === 'tsx' && kind[1] !== 'client') {
      problems.push(`${path}: only a .client test renders JSX, so only it may be .tsx`);
    }
    if (COLOCATED_ROOTS.test(path) && !path.split('/').includes('__tests__')) {
      problems.push(`${path}: a test beside its subject goes in a __tests__ folder`);
    }
  }
  return problems;
}

const trackedTests = (): string[] =>
  Bun.spawnSync(['git', 'ls-files', '*.test.ts', '*.test.tsx'], { cwd: REPO_ROOT })
    .stdout.toString()
    .split('\n')
    .filter(Boolean);

describe('every test file names its kind', () => {
  it('finds tests of all four kinds, so the rule reads the real tree', () => {
    const paths = trackedTests();
    for (const kind of ['unit', 'client', 'integration', 'client.integration']) {
      expect(paths.filter((path) => KIND.exec(path)?.[1] === kind).length).toBeGreaterThan(10);
    }
  });

  it('holds for every tracked test file', () => {
    expect(namingProblems(trackedTests())).toEqual([]);
  });

  it('catches a planted file of each wrong shape', () => {
    expect(
      namingProblems([
        'src/sidecar/__tests__/plain.test.ts',
        'src/sidecar/__tests__/view.unit.test.tsx',
        'tests/integration/flow.integration.test.tsx',
        'src/sidecar/query/outside.unit.test.ts',
        'scripts/lib/outside.unit.test.ts',
        '.storybook/outside.client.test.ts',
        'src/renderer/features/__tests__/good.client.test.tsx',
        'tests/integration/good.integration.test.ts',
        'tests/clientIntegration/good.client.integration.test.ts',
        'src/shared/__tests__/good.unit.test.ts'
      ])
    ).toEqual([
      'src/sidecar/__tests__/plain.test.ts: name the kind, one of .unit, .client, .integration, .client.integration',
      'src/sidecar/__tests__/view.unit.test.tsx: only a .client test renders JSX, so only it may be .tsx',
      'tests/integration/flow.integration.test.tsx: only a .client test renders JSX, so only it may be .tsx',
      'src/sidecar/query/outside.unit.test.ts: a test beside its subject goes in a __tests__ folder',
      'scripts/lib/outside.unit.test.ts: a test beside its subject goes in a __tests__ folder',
      '.storybook/outside.client.test.ts: a test beside its subject goes in a __tests__ folder'
    ]);
  });
});
