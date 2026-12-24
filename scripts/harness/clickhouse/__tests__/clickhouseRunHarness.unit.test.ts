import { afterAll, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The ClickHouse harness runner (`scripts/harness/clickhouse/run-harness.sh`): it passes a run
 * only with the completion line and exactly fifteen PASS lines, and it refuses a binary that holds
 * a key line, or a scan with a fixture key missing. The folder has CI's name and layout, because
 * the runner must tell the two keys apart by file name, not by the "clickhouse" in the folder.
 */

const root = mkdtempSync(join(tmpdir(), 'monghoul-harness-runner-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, 'clickhouse-harness');
mkdirSync(dir);

copyFileSync(
  join(REPO_ROOT, 'scripts/harness/clickhouse/run-harness.sh'),
  join(dir, 'run-harness.sh')
);
copyFileSync(
  join(REPO_ROOT, 'scripts/lib/fixture-credential-markers.txt'),
  join(dir, 'fixture-credential-markers.txt')
);
const copyKey = (engine: string) =>
  copyFileSync(
    join(REPO_ROOT, `docker/${engine}/certs/server.key`),
    join(dir, `${engine}-server.key`)
  );
copyKey('clickhouse');
copyKey('postgresql');

/** A fake harness: `passes` PASS lines, then the completion line. */
function fake(name: string, passes: number, extra = ''): string {
  const lines = Array.from({ length: passes }, (_, i) => `echo 'PASS [g] check ${i}'`);
  const path = join(dir, name);
  writeFileSync(
    path,
    `${lines.join('\n')}\necho 'ClickHouse harness: all checks pass'\n${extra}\n`
  );
  return path;
}

function run(binary: string): { code: number; text: string } {
  const result = Bun.spawnSync(['bash', join(dir, 'run-harness.sh'), 'bash', binary], {
    cwd: dir,
    env: { PATH: process.env['PATH'] ?? '' },
    stdout: 'pipe',
    stderr: 'pipe'
  });
  return {
    code: result.exitCode ?? 1,
    text: `${result.stdout.toString()}${result.stderr.toString()}`
  };
}

describe('the ClickHouse harness runner', () => {
  // Each case spawns bash a few times, which can pass bun test's 5 s default on Windows.
  it('passes fifteen checks in the folder CI makes, and no other count', () => {
    const full = run(fake('full.sh', 15));
    expect(full.text).toContain('run-harness: 15 of 15 checks pass');
    expect(full.code).toBe(0);
    const short = run(fake('short.sh', 14));
    expect(short.code).toBe(1);
    expect(short.text).toContain('14 PASS lines, not 15');
  }, 60_000);

  it('refuses a binary that holds a line of the PostgreSQL fixture key', () => {
    const line = readFileSync(join(dir, 'postgresql-server.key'), 'utf8')
      .split(/\r?\n/)
      .find((text) => text.length >= 40 && !text.startsWith('-----'));
    expect(line).toBeDefined();
    const result = run(fake('key.sh', 15, `# ${line}`));
    expect(result.code).toBe(1);
    expect(result.text).toContain('holds a fixture credential');
  }, 60_000);

  it.each(['clickhouse', 'postgresql'])(
    'fails closed when the %s key is missing',
    (engine) => {
      rmSync(join(dir, `${engine}-server.key`));
      const result = run(fake('nokey.sh', 15));
      copyKey(engine);
      expect(result.code).toBe(1);
      expect(result.text).toContain('fixture keys are both needed');
    },
    60_000
  );
});
