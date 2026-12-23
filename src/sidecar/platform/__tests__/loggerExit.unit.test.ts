import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * What the production logger does when the process exits immediately after writing.
 *
 * `pino.destination({ dest })` opens its file ASYNCHRONOUSLY and registers an
 * `on-exit-leak-free` hook that calls `flushSync()`. Exit before that open lands and the hook
 * throws `Error: sonic boom is not ready yet`, and the line never reaches the file: `app.log`
 * stays 0 bytes and the throw lands on top of the real failure. The fix is
 * `pino.destination({ fd: openSync(...) })`, so the fd exists before the hook can run. `sync:
 * false` stays, because a synchronous write on every log call is a worse trade.
 *
 * The path under test is an exit that has LOGGED and then flushed (`flushLogger()` in `app.ts`),
 * where the log file is the diagnosis. The child flushes, so the test does not measure pino's hook
 * winning a race, which a loaded machine loses.
 */
describe('the production logger survives an immediate exit', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function runChild(): Promise<{ logsDir: string; stderr: string; exitCode: number }> {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-logexit-'));
    dirs.push(dir);

    // Inherited `LOG_LEVEL=silent` would take the short-circuit branch and test nothing, and it
    // would PASS vacuously. So it is dropped from the environment rather than overridden. The child
    // deletes it as well: it is the one variable that can make this test lie.
    const { LOG_LEVEL: _silent, ...env } = process.env;

    // The three path knobs go in the SPAWN environment rather than in the child. Bun reads `HOME`
    // when a process starts and `os.homedir()` ignores a later assignment, and macOS is the one
    // platform whose logs path comes from `homedir()` alone. See `tests/helpers/loggerExitChild.ts`.
    const proc = Bun.spawn(['bun', 'tests/helpers/loggerExitChild.ts', dir], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...env, HOME: dir, MONGHOUL_DATA_DIR: dir, XDG_STATE_HOME: dir }
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ]);

    const logsDir = stdout.split('\n')[0]?.trim() ?? '';
    // Self-protecting: if a platform's path rules stop honouring the env knobs the child sets, the
    // real `app.log` would be the target. Fail instead of writing into the user's own logs.
    expect(logsDir).toStartWith(dir);

    return { logsDir, stderr, exitCode };
  }

  it('writes the line it logged before exiting', async () => {
    const { logsDir, exitCode } = await runChild();

    // The child exits 1 on purpose: it imitates a boot failure.
    expect(exitCode).toBe(1);
    const contents = readFileSync(join(logsDir, 'app.log'), 'utf8');
    expect(contents).toContain('the failure this run is meant to record');
  });

  it('does not print sonic-boom over the failure it was recording', async () => {
    const { stderr } = await runChild();

    // The exact string the hook threw. A boot-failure report wearing this stack instead of its
    // cause is the reason this case exists.
    expect(stderr).not.toContain('sonic boom is not ready yet');
    expect(stderr).not.toContain('on-exit-leak-free');
  });
});
