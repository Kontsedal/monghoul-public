import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  SHUTDOWN_GRACE_ENV,
  SHUTDOWN_MARGIN_MS,
  shutdownTimeoutMs
} from '@sidecar/platform/hostWatch';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The sidecar's own shutdown deadline. The host kills it at `SHUTDOWN_GRACE`, so the sidecar's
 * deadline must end first, or a slow close ends in a kill with no log line.
 */
describe('shutdownTimeoutMs', () => {
  it("ends the host's grace less the margin", () => {
    expect(shutdownTimeoutMs({ [SHUTDOWN_GRACE_ENV]: '1500' })).toBe(1500 - SHUTDOWN_MARGIN_MS);
  });

  it('keeps its own deadline when no host names a grace', () => {
    expect(shutdownTimeoutMs({})).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    for (const value of ['', 'soon', '-5', '1.5e3', '0']) {
      expect(shutdownTimeoutMs({ [SHUTDOWN_GRACE_ENV]: value })).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    }
  });

  it('takes half of a grace shorter than the margin', () => {
    expect(shutdownTimeoutMs({ [SHUTDOWN_GRACE_ENV]: '200' })).toBe(100);
  });

  it('reads the variable the shell sets, with the grace the shell waits', () => {
    // The Rust source with its line comments removed, so a commented-out constant cannot pass.
    const shell = readFileSync(join(REPO_ROOT, 'src-tauri/src/sidecar.rs'), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n');
    expect(shell).toContain(`const SHUTDOWN_GRACE_ENV: &str = "${SHUTDOWN_GRACE_ENV}";`);
    const grace = /const SHUTDOWN_GRACE: Duration = Duration::from_millis\((\d+)\);/.exec(shell);
    expect(Number(grace?.[1])).toBeGreaterThan(SHUTDOWN_MARGIN_MS);
  });
});
