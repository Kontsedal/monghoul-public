import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * The client integration runner. Separate from `vitest.config.ts` on purpose: these tests spawn
 * a real sidecar (and, for the Mongo-backed branches, need Docker), so they cannot gate every
 * commit the way the client suite does. They need the same `@renderer` / `@shared` resolution and
 * the same `virtual:` plugin surface as the renderer code they drive.
 *
 * **`environment: 'node'`.** The controller tree needs no DOM, and `node` is three times faster
 * than happy-dom here: 37s → 7s for the same files.
 *
 * Each file boots its own sidecar. That is why the worker count is machine-dependent (eight at a
 * time here, serial on CI); the `maxWorkers` note below carries the measurements behind it.
 *
 * **No global `EventSource` is needed.** The tree's SSE subscription
 * (`serverPush.controller.ts`) goes through the app's link (`trpcLinks.ts`), which reads the
 * stream with the `eventsource` package over `fetch` and the `Authorization` header. Node has no
 * global `EventSource` without a flag, so a run here proves the app does not use one.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer'),
      '@shared': resolve('src/shared'),
      '@sidecar': resolve('src/sidecar'),
      '@tests': resolve('tests')
    }
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.client.integration.test.ts'],
    setupFiles: ['src/renderer/testSetup.ts'],
    css: false,
    // The transform cache of this checkout, not `node_modules/.vitest-cache`: worktrees that share
    // one `node_modules` by a junction shared it too, and a run whose lockfile differed cleared it
    // while another run wrote to it (ENOTEMPTY at startup). `.vitest` is gitignored.
    fsModuleCachePath: resolve('.vitest/module-cache'),
    /**
     * **Serial under `CI`; up to eight at a time here.** The right number is a property of the
     * MACHINE, not of the suite.
     *
     * Each file boots its own Bun sidecar. The sidecars do not share files: the sidecar helper gives
     * every sidecar its own `mkdtempSync` directory and takes the port the server reports in
     * `SERVER_READY`, so only CPU and I/O contention matter. Measured on 16 cores, three runs at
     * each setting:
     *
     * | maxWorkers | wall clock | failures                          |
     * |-----------:|-----------:|-----------------------------------|
     * | serial     |     190.9s | 1 (`shell.client.integration.test.ts`, in every row) |
     * | 4          |      50.3s | 1 (same)                          |
     * | 6          |      36.0s | 1 (same)                          |
     * | 8          |      28.5s | 1 (same)                          |
     *
     * `ubuntu-latest` has FOUR cores. Eight workers there failed 5, then 4, then 15 of 564 cases,
     * and two workers still timed out on `waitFor`s in a set that moved run to run, often on the
     * FIRST wait of a case: a whole file never getting going rather than any case being slow. The
     * same 2x oversubscription passes here (`--maxWorkers=32` on 16 cores), because absolute I/O
     * and process-startup headroom matters, not the ratio. A longer wait budget makes it worse:
     * 25s inside a 30s `testTimeout` leaves so little room that a case with two waits dies by test
     * timeout instead, which reports worse. So `harness.ts` waits 10s everywhere and the
     * contention is addressed here.
     *
     * Serial costs wall clock (~190s here, several minutes on the runner against a 30-minute job
     * timeout), and that is worth paying for a job whose whole purpose is to be believed. If serial
     * flakes, the next suspect is the one shared `mongodb-plain` container rather than the worker
     * count.
     *
     * Raise the local number only with the failure count re-checked over several runs: a
     * timing-sensitive case here fails by *timeout*, which is exactly what contention produces.
     */
    maxWorkers: process.env['CI']
      ? 1
      : Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2))),
    // A sidecar boot plus real HTTP round-trips; the unit suite's 5s default is
    // not the right budget here.
    testTimeout: 30_000,
    hookTimeout: 90_000,
    /**
     * Branch-completeness is a MEASURED property, not an eyeballed one, so the runner carries its
     * own coverage scope: the layer this suite drives, and nothing else. That layer is the tree
     * `createAppRoot()` builds: the shell's controllers (`app.controller`, `detached.controller`,
     * `root`), the data layer and the workspace, with the platform under them. It holds their logic
     * files: a `.ts` file that is not `*.bridge.ts`, `use[A-Z]*.ts` or `*.view.*`
     * (`tests/helpers/client/fileKind.ts`). The view-layer files are the view tests' subject.
     *
     * The features and the result viewer are left out. The client suite owns their branches, with
     * its own floors in `vitest.config.ts`. This suite runs them as drive checks, one file per
     * engine, and counting every engine's menu and tree file here would measure the files, not the
     * tests.
     *
     * `all: true` on purpose: a controller no test has imported must appear as 0% rather than
     * vanish from the report. That is the difference between an inventory and a highlight reel.
     *
     * The thresholds are coverage floors: a measured baseline, cut to a whole percent, checked by
     * `bun run test:client:integration:coverage`. Never lower a floor. CI runs no coverage job, so
     * a change to this layer runs the script by hand.
     */
    coverage: {
      provider: 'v8',
      include: [
        'src/renderer/{platform,data,workspace}/**/*.ts',
        'src/renderer/{app.controller,detached.controller,root}.ts'
      ],
      exclude: [
        '**/*.d.ts',
        '**/*.bridge.ts',
        '**/use[A-Z]*.ts',
        '**/*.view.*',
        '**/*.types.ts',
        '**/*.test-utils.ts',
        '**/__tests__/**'
      ],
      all: true,
      reporter: ['text-summary', 'json'],
      reportsDirectory: 'coverage/clientIntegration',
      thresholds: {
        statements: 70,
        branches: 56,
        functions: 75,
        lines: 73,
        'src/renderer/data/queries/**': {
          statements: 86,
          branches: 70,
          functions: 82,
          lines: 89
        },
        'src/renderer/data/writes/**': {
          statements: 85,
          branches: 81,
          functions: 85,
          lines: 86
        },
        'src/renderer/workspace/**': {
          statements: 64,
          branches: 50,
          functions: 74,
          lines: 68
        },
        'src/renderer/platform/**': {
          statements: 55,
          branches: 42,
          functions: 59,
          lines: 56
        }
      }
    }
  }
});
