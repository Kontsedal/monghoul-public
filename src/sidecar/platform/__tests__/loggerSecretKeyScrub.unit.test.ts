import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Importing the logger in a DEV build must leave no root key in the environment.
 *
 * A dev logger's destination is a `pino.transport`, which is a worker thread, and a worker keeps
 * the environment it was spawned with for its whole life: deleting the variable in the parent
 * afterwards does not reach into it. So the delete has to have happened before the worker is
 * created, and the logger builds its transport at import. The scrub therefore lives in
 * `platform/secrets/secretKeyEnv.ts` and runs at import, not on first read in `secretKey.ts`.
 *
 * **This asserts the ordering, not the worker's memory.** A worker's environment cannot be read
 * from outside it, so the test asks the checkable question: at the moment the logger has been
 * built, is the variable already gone? Nothing in this child imports `secretKey.ts`, so a scrub
 * that waited for the first read would leave the variable there and fail this.
 *
 * A child process, for the reason `loggerExitChild.ts` gives: the suites run with
 * `LOG_LEVEL=silent`, which short-circuits `createLogger` before either branch, so the dev branch
 * is unreachable from inside a test process.
 */
describe('the dev logger and the root key', () => {
  it('has scrubbed MONGHOUL_SECRET_KEY by the time its transport worker exists', () => {
    const home = mkdtempSync(join(tmpdir(), 'monghoul-logger-scrub-'));
    // The suites run with `LOG_LEVEL=silent`, and a child that inherits it returns a bare pino
    // with no destination at all. Deleted rather than blanked: `logger.ts` passes an empty string
    // through as pino's level, and pino throws on it.
    const childEnv = { ...process.env };
    delete childEnv['LOG_LEVEL'];
    try {
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          [
            "const { logger } = await import('./src/sidecar/platform/logger');",
            'console.log(',
            '  JSON.stringify({',
            "    key: process.env['MONGHOUL_SECRET_KEY'] ?? null,",
            "    source: process.env['MONGHOUL_SECRET_KEY_SOURCE'] ?? null,",
            '    level: logger.level',
            '  })',
            ');',
            'process.exit(0);'
          ].join('\n')
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: {
            ...childEnv,
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            XDG_CONFIG_HOME: home,
            XDG_STATE_HOME: home,
            MONGHOUL_DATA_DIR: join(home, 'data'),
            // The dev branch is the one with the worker in it, and `silent` returns before both.
            NODE_ENV: 'development',
            MONGHOUL_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
            MONGHOUL_SECRET_KEY_SOURCE: 'keychain'
          }
        }
      );

      expect(child.status, child.stderr).toBe(0);
      const result = JSON.parse(child.stdout.trim().split('\n').pop()!);

      // The child really took the dev branch: it is the only one that logs at `debug`. Without
      // this the two assertions below would also pass on a `silent` logger, which spawns nothing
      // and proves nothing.
      expect(result.level).toBe('debug');

      expect(result.key).toBeNull();
      expect(result.source).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
