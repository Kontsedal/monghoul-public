import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Importing `platform/paths.ts` must touch NO filesystem.
 *
 * If it created both directories and chmodded them at module scope, any importer would do it:
 * one `bun test` file that transitively reached the module would take the developer's own
 * `~/Library/Application Support/Monghoul` and `~/Library/Logs/monghoul` from 755 to 700. macOS
 * is the platform that makes this unfixable from inside the test process: `getPlatformLogsPath`
 * reads `homedir()`, and Bun resolves that from the environment the process STARTED with, so
 * assigning `process.env.HOME` in a test moves nothing.
 *
 * A child process is therefore the only honest way to assert this. It gets a fake `HOME` and a
 * fake `MONGHOUL_DATA_DIR` in its spawn environment, imports the module, and the parent then
 * checks that the child created nothing under either. The same trick, and the same reason, as
 * `tests/helpers/loggerExitChild.ts`.
 */
describe('platform/paths import purity', () => {
  it('creates no directory and changes no mode when it is merely imported', () => {
    const home = mkdtempSync(join(tmpdir(), 'monghoul-paths-home-'));
    const data = join(home, 'data');
    try {
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          [
            "const p = await import('./src/sidecar/platform/paths');",
            'console.log(JSON.stringify({ userData: p.appPaths.userData, logs: p.appPaths.logs }));'
          ].join('\n')
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            XDG_CONFIG_HOME: home,
            XDG_STATE_HOME: home,
            MONGHOUL_DATA_DIR: data
          }
        }
      );

      expect(child.status, child.stderr).toBe(0);
      const paths = JSON.parse(child.stdout.trim().split('\n').pop()!);

      // The module resolved the paths it was asked for, so it really did run.
      expect(paths.userData).toBe(data);
      expect(paths.logs.startsWith(home)).toBe(true);

      // And it created neither of them. Asserting on the two resolved paths rather than on an
      // empty HOME, because the Bun runtime writes its own `.bun` there on startup.
      expect(existsSync(paths.userData)).toBe(false);
      expect(existsSync(paths.logs)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
