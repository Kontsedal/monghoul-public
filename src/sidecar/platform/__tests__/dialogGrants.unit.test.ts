import { describe, expect, it } from 'bun:test';
import { DialogGrantError, DialogGrants, MAX_GRANTS } from '@sidecar/platform/dialogGrants';
import {
  DIALOG_GRANT_PATH,
  HOST_SECRET_HEADER,
  handleHostRoute
} from '@sidecar/platform/hostRoutes';

/**
 * The dialog grants and the host route that issues them: a grant has one purpose, a write grant is
 * single use, a grant lives in one store, and only the host secret opens the route.
 */

const reasonOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof DialogGrantError ? [error.reason, error.message] : String(error);
  }
  return 'no error';
};

describe('the dialog grant store', () => {
  it('issues an opaque grant that redeems to its path for its purpose', () => {
    const grants = new DialogGrants();
    const grant = grants.issue('/tmp/in.json', 'read');
    expect(grant).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(grant).not.toContain('in.json');
    expect(grants.redeem(grant, 'read')).toBe('/tmp/in.json');
    expect(grants.issue('/tmp/in.json', 'read')).not.toBe(grant);
  });

  it('issues 32 random bytes per grant, with no shared prefix or pattern', () => {
    const grants = new DialogGrants();
    const issued = Array.from({ length: 200 }, () => grants.issue('/tmp/in.json', 'read'));
    expect(issued.every((grant) => Buffer.from(grant, 'base64url').length === 32)).toBe(true);
    // A counter or a hash of the path would share its first characters across grants.
    expect(new Set(issued.map((grant) => grant.slice(0, 6))).size).toBe(200);
  });

  it('refuses a grant of another purpose', () => {
    const grants = new DialogGrants();
    const read = grants.issue('/tmp/in.json', 'read');
    const directory = grants.issue('/tmp', 'directory');
    expect(reasonOf(() => grants.redeem(read, 'write'))).toEqual([
      'purpose',
      'The file grant is for another purpose'
    ]);
    expect(reasonOf(() => grants.redeem(directory, 'read'))[0]).toBe('purpose');
    // A refused purpose does not use the grant.
    expect(grants.redeem(read, 'read')).toBe('/tmp/in.json');
  });

  it('redeems a write grant once, and a read or a directory grant again', () => {
    const grants = new DialogGrants();
    const write = grants.issue('/tmp/out.json', 'write');
    const read = grants.issue('/tmp/in.json', 'read');
    const directory = grants.issue('/tmp', 'directory');
    expect(grants.redeem(write, 'write')).toBe('/tmp/out.json');
    expect(reasonOf(() => grants.redeem(write, 'write'))).toEqual([
      'used',
      'The file grant was used'
    ]);
    expect([grants.redeem(read, 'read'), grants.redeem(read, 'read')]).toEqual([
      '/tmp/in.json',
      '/tmp/in.json'
    ]);
    expect([grants.redeem(directory, 'directory'), grants.redeem(directory, 'directory')]).toEqual([
      '/tmp',
      '/tmp'
    ]);
  });

  it('refuses an unknown grant, and a grant of another store (another session)', () => {
    const session = new DialogGrants();
    const next = new DialogGrants();
    const grant = session.issue('/tmp/in.json', 'read');
    expect(reasonOf(() => next.redeem(grant, 'read'))).toEqual([
      'unknown',
      'The file grant is not known'
    ]);
    expect(reasonOf(() => session.redeem('made-up', 'read'))[0]).toBe('unknown');
  });

  it('keeps at most its limit of grants and drops the oldest first', () => {
    expect(MAX_GRANTS).toBe(1000);
    const grants = new DialogGrants(3);
    const first = grants.issue('/tmp/1.json', 'read');
    const second = grants.issue('/tmp/2.json', 'read');
    const third = grants.issue('/tmp/3.json', 'read');
    expect(grants.redeem(first, 'read')).toBe('/tmp/1.json');
    const fourth = grants.issue('/tmp/4.json', 'read');
    expect(reasonOf(() => grants.redeem(first, 'read'))[0]).toBe('unknown');
    expect([second, third, fourth].map((g) => grants.redeem(g, 'read'))).toEqual([
      '/tmp/2.json',
      '/tmp/3.json',
      '/tmp/4.json'
    ]);
  });
});

describe('the host route', () => {
  const SECRET = 'host-secret-value';
  const ABSOLUTE = process.platform === 'win32' ? 'C:\\data\\in.json' : '/data/in.json';
  const call = (
    grants: DialogGrants,
    init: { secret?: string | null; body?: unknown; method?: string; path?: string } = {},
    secret = SECRET
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (init.secret !== null) headers[HOST_SECRET_HEADER] = init.secret ?? SECRET;
    const method = init.method ?? 'POST';
    return handleHostRoute(
      new Request(`http://127.0.0.1:1${init.path ?? DIALOG_GRANT_PATH}`, {
        method,
        headers,
        ...(method === 'POST'
          ? {
              body:
                typeof init.body === 'string'
                  ? init.body
                  : JSON.stringify(init.body ?? { path: ABSOLUTE, purpose: 'read' })
            }
          : {})
      }),
      { secret, grants }
    );
  };

  it('issues a grant for an absolute path and a known purpose', async () => {
    const grants = new DialogGrants();
    const response = await call(grants);
    const { grant } = (await response.json()) as { grant: string };
    expect(response.status).toBe(200);
    expect(grants.redeem(grant, 'read')).toBe(ABSOLUTE);
  });

  it('issues the purpose the request names', async () => {
    const grants = new DialogGrants();
    const issued = [];
    for (const purpose of ['write', 'directory'] as const) {
      const response = await call(grants, { body: { path: ABSOLUTE, purpose } });
      const { grant } = (await response.json()) as { grant: string };
      issued.push(grants.redeem(grant, purpose));
    }
    expect(issued).toEqual([ABSOLUTE, ABSOLUTE]);
  });

  it('refuses a request without the secret or with a wrong one, and issues nothing', async () => {
    const grants = new DialogGrants();
    const statuses = [
      (await call(grants, { secret: null })).status,
      (await call(grants, { secret: 'wrong-secret-value' })).status,
      (await call(grants, { secret: 'x' })).status,
      // The secret is checked first, so a caller without it learns nothing about the method.
      (await call(grants, { secret: null, method: 'GET' })).status
    ];
    expect(statuses).toEqual([401, 401, 401, 401]);
  });

  it('refuses a relative path, a bad purpose, a body that is not JSON, and another method', async () => {
    const grants = new DialogGrants();
    const answers = [];
    for (const init of [
      { body: { path: 'in.json', purpose: 'read' } },
      { body: { path: ABSOLUTE, purpose: 'delete' } },
      { body: { path: 42, purpose: 'read' } },
      { body: 'not json' },
      { method: 'GET' }
    ]) {
      const response = await call(grants, init);
      answers.push([response.status, ((await response.json()) as { error: string }).error]);
    }
    expect(answers).toEqual([
      [400, 'The path is not absolute'],
      [400, 'The purpose is not read, write or directory'],
      [400, 'The path is not absolute'],
      [400, 'The body is not JSON'],
      [405, 'Method not allowed']
    ]);
  });

  it('answers 404 on any other host path', async () => {
    const grants = new DialogGrants();
    expect((await call(grants, { path: '/host/other' })).status).toBe(404);
  });
});
