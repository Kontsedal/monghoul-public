import { afterAll, beforeAll } from 'bun:test';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCK_FILE = join(tmpdir(), 'monghoul-test-cleanup.lock');

/**
 * Clean up stopped/exited Docker containers from previous test runs.
 * Only removes non-running containers to avoid interfering with parallel workers.
 * Uses a lock file so only the first worker performs the cleanup.
 */
async function cleanupStoppedContainers() {
  try {
    if (existsSync(LOCK_FILE)) {
      const content = Bun.file(LOCK_FILE);
      const timestamp = parseInt(await content.text(), 10);
      if (Date.now() - timestamp < 30_000) {
        return;
      }
    }
    writeFileSync(LOCK_FILE, Date.now().toString());
  } catch {
    return;
  }

  try {
    const Docker = (await import('dockerode')).default;
    const docker = new Docker();
    const containers = await docker.listContainers({ all: true });
    const stopped = containers.filter(
      (c) => c.Names?.some((name) => name.includes('monghoul-test')) && c.State !== 'running'
    );

    if (stopped.length > 0) {
      console.log(`Cleaning up ${stopped.length} stopped test container(s)...`);
      for (const info of stopped) {
        try {
          await docker.getContainer(info.Id).remove({ force: true });
        } catch {}
      }
    }
  } catch {
    // Docker not available or cleanup failed - not critical
  }
}

beforeAll(async () => {
  await cleanupStoppedContainers();
});

afterAll(async () => {
  try {
    unlinkSync(LOCK_FILE);
  } catch {}
});
