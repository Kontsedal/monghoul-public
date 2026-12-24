/**
 * Subprocess entry point for `src/sidecar/platform/__tests__/loggerExit.unit.test.ts`.
 *
 * It has to be a separate process for two reasons that compound. `logger.ts` builds its
 * destination at MODULE SCOPE, reading `LOG_LEVEL` and `appPaths` once, and the test suites run
 * with `LOG_LEVEL=silent`, which short-circuits the production branch entirely, so the branch
 * under test is unreachable from inside a test process. And the thing being measured is what
 * happens at `process.exit`, which a test process cannot do to itself and keep reporting.
 *
 * Usage:
 *   bun tests/helpers/loggerExitChild.ts <logsDir>
 *       Redirects `appPaths.logs` into <logsDir>, logs one line, flushes and exits(1), the shape
 *       of a boot failure. Prints the resolved logs directory on stdout as its first line so the
 *       caller never has to re-derive the platform's path rules.
 *
 * The redirection uses each platform's own knob rather than a test-only one, because there is no
 * test-only one: `MONGHOUL_DATA_DIR` covers Windows, `XDG_STATE_HOME` covers Linux, and `HOME`
 * covers macOS (`~/Library/Logs/<app>`).
 *
 * **The caller sets all three in the SPAWN environment, and this file must not set them.** Bun
 * reads `HOME` when the process starts, and `os.homedir()` then ignores an assignment to
 * `process.env['HOME']`. Node honours that assignment, so the difference is Bun's. macOS is the
 * only platform whose logs path comes from `homedir()` alone, so setting `HOME` here would move
 * nothing there: `paths.ts` would resolve the real `~/Library/Logs/monghoul` and this child would
 * write its line into the user's own `app.log`, while Windows and Linux, which read their knob out
 * of `process.env` at import time, would pass.
 *
 * This child also REFUSES to log when the resolved directory is not the one it was asked for. The
 * caller asserts the same thing, but it can only assert after this process has written and exited.
 * That assertion reports the mistake; this guard is what prevents it.
 */
// Every import below is dynamic, deliberately — the env has to be set before `paths.ts` and
// `logger.ts` read it at module scope. TS does not count a dynamic import as making a module, so
// top-level `await` needs this line.
export {};

const [, , logsDir] = process.argv;
if (!logsDir) {
  console.error('usage: loggerExitChild.ts <logsDir>');
  process.exit(2);
}

// The three path knobs arrive in the spawn environment. See the note above.
// The production branch is the one with the destination; `silent` would return a bare pino.
delete process.env['LOG_LEVEL'];
process.env['NODE_ENV'] = 'production';
delete process.env['TAURI_ENV_DEBUG'];

const { appPaths } = await import('../../src/sidecar/platform/paths');

// First line of stdout, before the logger writes its own copy there.
console.log(appPaths.logs);

// Checked before the logger is imported, because importing it opens the destination file.
if (!appPaths.logs.startsWith(logsDir)) {
  console.error(`refusing to log: ${appPaths.logs} is not inside ${logsDir}`);
  process.exit(3);
}

const { logger, flushLoggerAndExit } = await import('../../src/sidecar/platform/logger');

logger.error('the failure this run is meant to record');

/**
 * `flushLoggerAndExit()`, because that is the path the app takes. It waits for a write in flight
 * (`afterPendingWrite`): a bare `flushLogger()` and `process.exit` lose the line whenever
 * SonicBoom's async write has not landed, which happens under load.
 *
 * The raw exit, where pino's `on-exit-leak-free` hook is the only thing between the line and the
 * file, is not measured. No production path depends on that hook winning its race (every exit in
 * `app.ts` that logs flushes first, and `index.ts` writes a boot failure to stderr), and on a
 * saturated machine it loses, so a test of it would fail on load rather than on a defect.
 *
 * It still catches the regression it exists for. `flushSync()` on a destination whose file is not
 * open throws `sonic boom is not ready yet`, `flushLogger` swallows that by design, and the file
 * is then EMPTY, which is what the caller asserts on. Reintroduce `pino.destination({ dest })`
 * in place of `{ fd: openSync(...) }` and this still fails.
 */
flushLoggerAndExit(1);
