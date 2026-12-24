import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The fixtures and the demo servers use known test passwords, and `mongodb-plain` uses none. A port
 * that Docker publishes with no address listens on every interface, so a contributor on a shared
 * network would expose those servers. This test holds every published port of every compose file
 * in `docker/` to `127.0.0.1`.
 */

const ROOT = join(REPO_ROOT, 'docker');

const COMPOSE_FILES = readdirSync(ROOT).filter((name) => /^docker-compose.*\.ya?ml$/.test(name));

interface PublishedPort {
  where: string;
  entry: unknown;
}

/** Each entry under `ports:` in `file`, with the file and the service it belongs to. */
function publishedPorts(file: string): PublishedPort[] {
  const parsed = Bun.YAML.parse(readFileSync(join(ROOT, file), 'utf8')) as {
    services?: Record<string, { ports?: unknown[] }>;
  };
  return Object.entries(parsed.services ?? {}).flatMap(([service, body]) =>
    (body.ports ?? []).map((entry) => ({ where: `${file} ${service}`, entry }))
  );
}

/** The short syntax with a host address, or the long syntax with `host_ip`. */
function bindsLoopback(entry: unknown): boolean {
  if (typeof entry === 'string') return entry.startsWith('127.0.0.1:');
  if (typeof entry === 'object' && entry !== null) {
    return (entry as { host_ip?: unknown }).host_ip === '127.0.0.1';
  }
  return false;
}

describe('the compose files', () => {
  it('include the MongoDB fixtures and the demo', () => {
    expect(COMPOSE_FILES).toContain('docker-compose.test.yml');
    expect(COMPOSE_FILES).toContain('docker-compose.demo.yml');
  });

  it('publish at least one port each, so the check below reads something', () => {
    for (const file of COMPOSE_FILES) expect(publishedPorts(file).length).toBeGreaterThan(0);
  });

  it('publish every port on 127.0.0.1 only', () => {
    const open = COMPOSE_FILES.flatMap(publishedPorts)
      .filter(({ entry }) => !bindsLoopback(entry))
      .map(({ where, entry }) => `${where}: ${JSON.stringify(entry)}`);
    expect(open).toEqual([]);
  });

  it('count a port with no address, or on every interface, as open', () => {
    expect(bindsLoopback('27025:27017')).toBe(false);
    expect(bindsLoopback('0.0.0.0:27025:27017')).toBe(false);
    expect(bindsLoopback({ target: 27017, published: 27025 })).toBe(false);
    expect(bindsLoopback({ target: 27017, published: 27025, host_ip: '127.0.0.1' })).toBe(true);
  });
});
