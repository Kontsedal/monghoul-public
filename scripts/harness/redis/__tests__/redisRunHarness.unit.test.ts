import { afterAll, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The Redis harness runner (`scripts/harness/redis/run-harness.sh`): it passes a run only with
 * HARNESS_REDIS_REQUIRED, the completion line and exactly the PASS lines the environment asks for
 * (13, 14 with TLS, 15 with the refused CA too), and it refuses a binary that holds a fixture
 * marker or a key line, or a scan with an engine's key missing. The folder is laid out as CI lays
 * it out: the runner, the markers and the keys beside the binary.
 */

const ROOT = REPO_ROOT;
const dir = mkdtempSync(join(tmpdir(), 'monghoul-harness-runner-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

copyFileSync(join(ROOT, 'scripts/harness/redis/run-harness.sh'), join(dir, 'run-harness.sh'));
copyFileSync(
  join(ROOT, 'scripts/lib/fixture-credential-markers.txt'),
  join(dir, 'fixture-credential-markers.txt')
);
for (const engine of ['clickhouse', 'postgresql', 'redis']) {
  copyFileSync(join(ROOT, `docker/${engine}/certs/server.key`), join(dir, `${engine}-server.key`));
}

/** A fake harness: `passes` PASS lines, then the completion line unless `done` is false. */
function fake(name: string, passes: number, extra = '', done = true): string {
  const lines = Array.from({ length: passes }, (_, i) => `echo 'PASS [g] check ${i}'`);
  if (done) lines.push("echo 'Redis harness: all checks pass'");
  const path = join(dir, name);
  writeFileSync(path, `${lines.join('\n')}\n${extra}\n`);
  return path;
}

const TLS = {
  HARNESS_REDIS_CA: 'ca.crt',
  HARNESS_REDIS_TLS_PORT: '1',
  HARNESS_REDIS_OTHER_CA: 'other-ca.crt'
};

function run(binary: string, env: Record<string, string>): { code: number; text: string } {
  const result = Bun.spawnSync(['bash', join(dir, 'run-harness.sh'), 'bash', binary], {
    cwd: dir,
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe'
  });
  return {
    code: result.exitCode ?? 1,
    text: `${result.stdout.toString()}${result.stderr.toString()}`
  };
}

describe('the Redis harness runner', () => {
  // Each case spawns bash a few times: about 6 s on Windows, past bun test's 5 s default.
  it('passes 15 with TLS and the refused CA, 13 with neither, and no other count', () => {
    expect(run(fake('full.sh', 15), { HARNESS_REDIS_REQUIRED: '1', ...TLS }).text).toContain(
      'run-harness: 15 of 15 checks pass'
    );
    expect(run(fake('plain.sh', 13), { HARNESS_REDIS_REQUIRED: '1' }).text).toContain(
      'run-harness: 13 of 13 checks pass'
    );
    const short = run(fake('short.sh', 14), { HARNESS_REDIS_REQUIRED: '1', ...TLS });
    expect(short.code).toBe(1);
    expect(short.text).toContain('14 PASS lines, not 15');
    const extra = run(fake('extra.sh', 15), { HARNESS_REDIS_REQUIRED: '1' });
    expect(extra.text).toContain('15 PASS lines, not 13');
  }, 60_000);

  it('refuses a run with no HARNESS_REDIS_REQUIRED, or with no completion line', () => {
    const skipped = run(fake('skipped.sh', 13), {});
    expect(skipped.code).toBe(1);
    expect(skipped.text).toContain('HARNESS_REDIS_REQUIRED is not 1');
    const unfinished = run(fake('unfinished.sh', 13, '', false), { HARNESS_REDIS_REQUIRED: '1' });
    expect(unfinished.code).toBe(1);
    expect(unfinished.text).toContain('no "Redis harness: all checks pass" line');
  }, 60_000);

  it('refuses a binary that holds a fixture marker or a line of a fixture key', () => {
    const marker = run(fake('marker.sh', 13, '# monghoul-fixture-admin'), {
      HARNESS_REDIS_REQUIRED: '1'
    });
    expect(marker.code).toBe(1);
    expect(marker.text).toContain('holds a fixture credential');
    const line = readFileSync(join(dir, 'redis-server.key'), 'utf8')
      .split(/\r?\n/)
      .find((text) => text.length >= 40 && !text.startsWith('-----'));
    expect(line).toBeDefined();
    const key = run(fake('key.sh', 13, `# ${line}`), { HARNESS_REDIS_REQUIRED: '1' });
    expect(key.code).toBe(1);
    expect(key.text).toContain('holds a fixture credential');
  }, 60_000);

  it("fails closed when an engine's key is missing", () => {
    rmSync(join(dir, 'redis-server.key'));
    const missing = run(fake('nokey.sh', 13), { HARNESS_REDIS_REQUIRED: '1' });
    expect(missing.code).toBe(1);
    expect(missing.text).toContain('ClickHouse, PostgreSQL and Redis fixture keys are all needed');
  }, 60_000);
});
