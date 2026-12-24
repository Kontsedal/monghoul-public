import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * The build's `editor-injected-types` plugin, stubbed.
 *
 * `editor/mongodb/injectedTypes.ts` imports `virtual:editor-injected-types`, which `vite.config.ts`
 * generates by reading ~40 `.d.ts` files off disk so Monaco can type the query sandbox. Tests
 * never assert on those strings, and generating them would add seconds to every run. But the
 * module has to RESOLVE, because the modal registries are static, so any test that touches
 * `registry.tsx` transitively imports the editor. An empty map is the honest stub: the
 * editor reads it and injects nothing.
 */
function editorInjectedTypesStub() {
  const VIRTUAL_ID = 'virtual:editor-injected-types';
  const RESOLVED_ID = `\0${VIRTUAL_ID}`;
  return {
    name: 'editor-injected-types-stub',
    resolveId(id: string) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id: string) {
      return id === RESOLVED_ID ? 'export const EDITOR_INJECTED_TYPES = {};' : undefined;
    }
  };
}

/**
 * Whether this run measures coverage. v8 coverage slows every test that runs the source, so a
 * run with it gets a longer test budget, and a test that times the code skips there.
 */
const coverageRun = process.argv.some((arg) => arg.startsWith('--coverage'));

export default defineConfig({
  plugins: [react(), editorInjectedTypesStub()],
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer'),
      '@shared': resolve('src/shared'),
      '@tests': resolve('tests')
    }
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    // A client test is named `*.client.test.ts(x)`. It sits in a `__tests__` folder beside its
    // subject, or under `tests/` when it is a rule over the whole tree or tests a test helper.
    include: ['{src,tests,.storybook}/**/*.client.test.{ts,tsx}'],
    setupFiles: ['src/renderer/testSetup.ts', 'src/renderer/testRootDisposal.ts'],
    /**
     * **Parallel, on threads, a measured choice.** Run serially, the suite spends most of its
     * time on per-file overhead: on 329 files, ~305s in all and only 78s running tests (98s booting
     * happy-dom, 61s importing, 26s setup). Parallelism reclaims that overhead:
     *
     * | pool                    | wall clock | result           |
     * |-------------------------|-----------:|------------------|
     * | serial                  |     304.7s | 329 files green  |
     * | `forks`, parallel       |      50.6s | 329 files green  |
     * | `threads`, parallel     |      42.2s | 329 files green  |
     *
     * Peak memory across every worker during the threads run was **3.8 GB**, sampled at 2s
     * intervals, against 19 GB free on the smallest machine this runs on. If an out-of-memory
     * failure ever appears, `forks` above is the drop-in fallback, since each fork carries its
     * own heap.
     *
     * Parallelism is safe despite the module-level olas query singletons (`connectionsQuery`
     * and friends, which tests drive with `setData`) because `isolate` defaults to **true**:
     * every file gets its own module registry, so one file's seeded cache cannot reach
     * another's. Turning `isolate` off would be the next speedup available and is deliberately
     * NOT taken, because those singletons make it unsafe.
     *
     * Splitting the DOM-free files onto `environment: 'node'` is not worth it either: it was
     * measured at ~5s of the 42s once spread across workers, against a trap for every new test
     * file (6 of the 103 candidates needed a DOM transitively and failed under `node`).
     */
    pool: 'threads',
    // Under coverage, a test that reads the source or renders the whole app ran past the 5 s
    // default on a busy machine and passed alone.
    ...(coverageRun ? { testTimeout: 30_000, hookTimeout: 30_000 } : {}),
    // A timing budget means nothing under coverage: `tests/helpers/client/coverageRun.ts` reads it.
    env: { MONGHOUL_COVERAGE_RUN: coverageRun ? '1' : '0' },
    css: false,
    // The transform cache of this checkout, not `node_modules/.vitest-cache`: worktrees that share
    // one `node_modules` by a junction shared it too, and a run whose lockfile differed cleared it
    // while another run wrote to it (ENOTEMPTY at startup). `.vitest` is gitignored.
    fsModuleCachePath: resolve('.vitest/module-cache'),
    /**
     * The coverage floors that `bun run test:client:coverage` must hold: a measured baseline, cut
     * to a whole percent. Never lower a floor. A drop that removed code causes is made up with
     * tests of the code that replaced it. The global numbers count every file in the scope, also
     * the files a glob below matches.
     *
     * The scope is the renderer's product code, and a renderer file no test loads counts at 0%.
     * Files a client test only loads are left out, because this suite does not own them:
     * - `src/shared/` and `src/sidecar/`: the unit tests own them, and `bun run coverage:server`
     *   holds their floors.
     * - the stories and `.storybook/`: scenes for `bun run shot`, which no user runs.
     * - the test setup files, the tests and their helpers.
     */
    coverage: {
      provider: 'v8',
      include: ['src/renderer/**/*.{ts,tsx}'],
      exclude: [
        '**/__tests__/**',
        '**/*.d.ts',
        '**/*.stories.tsx',
        'src/renderer/stories/**',
        'src/renderer/testSetup.ts',
        'src/renderer/testRootDisposal.ts'
      ],
      reportsDirectory: 'coverage/client',
      thresholds: {
        statements: 92,
        branches: 87,
        functions: 90,
        lines: 94,
        'src/renderer/platform/**': { statements: 92, branches: 84, functions: 89, lines: 92 },
        'src/renderer/data/**': { statements: 94, branches: 87, functions: 94, lines: 95 },
        'src/renderer/workspace/**': { statements: 95, branches: 92, functions: 95, lines: 97 },
        'src/renderer/results/**': { statements: 94, branches: 87, functions: 93, lines: 96 },
        'src/renderer/features/**': { statements: 92, branches: 86, functions: 89, lines: 94 },
        'src/renderer/editor/**': { statements: 88, branches: 85, functions: 86, lines: 90 }
      }
    }
  }
});
