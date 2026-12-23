import { describe, expect, it } from 'bun:test';
import { AtlasApiError } from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import { mapAtlasApiError, mapUserMgmtError } from '@sidecar/providers/mongodb/atlas/mongoErrors';
import { TRPCError } from '@trpc/server';

/**
 * Every user/role administration call in the users router funnels its failures through
 * `mapUserMgmtError`, which is the difference between the renderer showing "Not authorized to
 * create the user. This needs userAdmin" and showing a raw driver dump. What matters is that each
 * recognised shape lands on the right tRPC code and that an UNrecognised error is rethrown
 * untouched rather than flattened into a wrong one.
 *
 * MongoDB is inconsistent about which of `code` / `codeName` / `message` it populates, depending
 * on server version and deployment (self-hosted vs Atlas), so each branch is driven from every
 * field it claims to recognise.
 */

/**
 * Both mappers always throw; this returns what came out so the assertions stay flat.
 *
 * `fn` is typed `() => unknown` rather than `() => never` on purpose: with `never`, the final
 * `throw` below is statically unreachable and the guard that catches a mapper which stopped
 * throwing would be compiled away as dead code.
 */
function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected the mapper to throw');
}

describe('mapAtlasApiError', () => {
  it('maps 401 onto UNAUTHORIZED with a key hint', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(401, 'Unauthorized'), 'list the database users')
    ) as TRPCError;

    expect(err).toBeInstanceOf(TRPCError);
    expect(err.code).toBe('UNAUTHORIZED');
    expect(err.message).toContain('list the database users');
    expect(err.message).toContain('Atlas API public/private key');
  });

  /** 403 from Atlas is nearly always the API key's IP access list — the hint says so. */
  it('maps 403 onto FORBIDDEN with the IP access-list hint', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(403, 'Forbidden'), 'create the user')
    ) as TRPCError;

    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toContain('access list');
    expect(err.message).toContain('Project Database Access Admin');
  });

  it('maps 404 onto NOT_FOUND', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(404, 'No such group'), 'find the project')
    ) as TRPCError;

    expect(err.code).toBe('NOT_FOUND');
  });

  it('maps 409 onto CONFLICT', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(409, 'Already exists'), 'create the user')
    ) as TRPCError;

    expect(err.code).toBe('CONFLICT');
  });

  it('maps any other 4xx onto BAD_REQUEST', () => {
    for (const status of [400, 422, 429]) {
      const err = caught(() =>
        mapAtlasApiError(new AtlasApiError(status, 'nope'), 'do the thing')
      ) as TRPCError;
      expect(err.code).toBe('BAD_REQUEST');
    }
  });

  it('maps 5xx onto INTERNAL_SERVER_ERROR', () => {
    for (const status of [500, 502, 503]) {
      const err = caught(() =>
        mapAtlasApiError(new AtlasApiError(status, 'boom'), 'do the thing')
      ) as TRPCError;
      expect(err.code).toBe('INTERNAL_SERVER_ERROR');
    }
  });

  it('prefers the API detail over the bare message', () => {
    const err = caught(() =>
      mapAtlasApiError(
        new AtlasApiError(400, 'Bad Request', 'INVALID_ATTRIBUTE', 'roleName is not valid'),
        'update the user'
      )
    ) as TRPCError;

    expect(err.message).toContain('roleName is not valid');
  });

  it('falls back to the message when no detail was returned', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(400, 'Bad Request'), 'update the user')
    ) as TRPCError;

    expect(err.message).toContain('Bad Request');
  });

  it('adds no hint for statuses other than 401 and 403', () => {
    const err = caught(() =>
      mapAtlasApiError(new AtlasApiError(404, 'missing'), 'find it')
    ) as TRPCError;

    expect(err.message).toBe('Could not find it: missing.');
  });
});

describe('mapUserMgmtError', () => {
  describe('permission denied', () => {
    it('maps the numeric Unauthorized code', () => {
      const err = caught(() => mapUserMgmtError({ code: 13 }, 'create the user')) as TRPCError;

      expect(err.code).toBe('FORBIDDEN');
      expect(err.message).toContain('create the user');
      expect(err.message).toContain('userAdmin');
    });

    it('maps the Unauthorized codeName', () => {
      const err = caught(() =>
        mapUserMgmtError({ codeName: 'Unauthorized' }, 'drop the role')
      ) as TRPCError;

      expect(err.code).toBe('FORBIDDEN');
    });

    it('maps a bare "not authorized" message with no code at all', () => {
      const err = caught(() =>
        mapUserMgmtError(new Error('not authorized on admin to execute command'), 'list the users')
      ) as TRPCError;

      expect(err.code).toBe('FORBIDDEN');
    });

    /** Shared-tier Atlas blocks the command outright, with no driver error code. */
    it('maps the Atlas shared-tier refusal', () => {
      const err = caught(() =>
        mapUserMgmtError(
          new Error('createUser is not allowed in this Atlas tier'),
          'create the user'
        )
      ) as TRPCError;

      expect(err.code).toBe('FORBIDDEN');
      expect(err.message).toContain('Atlas console');
    });
  });

  describe('missing target', () => {
    it('maps UserNotFound by codeName', () => {
      const err = caught(() =>
        mapUserMgmtError({ codeName: 'UserNotFound' }, 'update the user')
      ) as TRPCError;

      expect(err.code).toBe('NOT_FOUND');
      expect(err.message).toContain('no longer exists');
    });

    it('maps RoleNotFound by codeName', () => {
      const err = caught(() =>
        mapUserMgmtError({ codeName: 'RoleNotFound' }, 'grant the role')
      ) as TRPCError;

      expect(err.code).toBe('NOT_FOUND');
    });

    it('maps the numeric UserNotFound (11) and RoleNotFound (31) codes', () => {
      expect((caught(() => mapUserMgmtError({ code: 11 }, 'x')) as TRPCError).code).toBe(
        'NOT_FOUND'
      );
      expect((caught(() => mapUserMgmtError({ code: 31 }, 'x')) as TRPCError).code).toBe(
        'NOT_FOUND'
      );
    });
  });

  describe('duplicate target', () => {
    it('maps the duplicate-key code', () => {
      const err = caught(() => mapUserMgmtError({ code: 11000 }, 'create the user')) as TRPCError;

      expect(err.code).toBe('CONFLICT');
      expect(err.message).toContain('already exists');
    });

    it('maps the DuplicateKey codeName', () => {
      const err = caught(() =>
        mapUserMgmtError({ codeName: 'DuplicateKey' }, 'create the role')
      ) as TRPCError;

      expect(err.code).toBe('CONFLICT');
    });

    it('maps a bare "already exists" message', () => {
      const err = caught(() =>
        mapUserMgmtError(new Error('User "app@admin" already exists'), 'create the user')
      ) as TRPCError;

      expect(err.code).toBe('CONFLICT');
    });
  });

  describe('Atlas-managed connections', () => {
    it('delegates an AtlasApiError to the Atlas mapper', () => {
      const err = caught(() =>
        mapUserMgmtError(new AtlasApiError(403, 'Forbidden'), 'create the user')
      ) as TRPCError;

      expect(err.code).toBe('FORBIDDEN');
      // The Atlas hint, not the userAdmin one — proof it took the Atlas branch.
      expect(err.message).toContain('access list');
    });

    it('delegates a 404 as NOT_FOUND rather than falling through to the driver branches', () => {
      const err = caught(() =>
        mapUserMgmtError(new AtlasApiError(404, 'Not found'), 'find the user')
      ) as TRPCError;

      expect(err.code).toBe('NOT_FOUND');
    });
  });

  describe('unrecognised errors', () => {
    /**
     * The rethrow is deliberate: an error this function does not understand must reach the tRPC
     * `errorFormatter` intact so it gets LOGGED, rather than being relabelled as a 400 that
     * nobody investigates.
     */
    it('rethrows an unrelated driver error unchanged', () => {
      const original = Object.assign(new Error('connection timed out'), { code: 89 });

      const err = caught(() => mapUserMgmtError(original, 'create the user'));

      expect(err).toBe(original);
      expect(err).not.toBeInstanceOf(TRPCError);
    });

    it('rethrows a plain string', () => {
      expect(caught(() => mapUserMgmtError('something went wrong', 'x'))).toBe(
        'something went wrong'
      );
    });

    it('rethrows null and undefined rather than crashing on the property reads', () => {
      expect(caught(() => mapUserMgmtError(null, 'x'))).toBeNull();
      expect(caught(() => mapUserMgmtError(undefined, 'x'))).toBeUndefined();
    });

    it('ignores a non-string message and non-number code instead of throwing on them', () => {
      const original = { message: { nested: true }, code: '13' };

      expect(caught(() => mapUserMgmtError(original, 'x'))).toBe(original);
    });
  });

  /**
   * Branch ORDER matters, and only a conflicting error proves it. MongoDB can return `code: 13`
   * alongside an "already exists" message. Permission-denied is checked first, so the user is told
   * to fix their privileges rather than that the user already exists.
   */
  it('prefers permission-denied over duplicate when an error carries both', () => {
    const err = caught(() =>
      mapUserMgmtError({ code: 13, message: 'user already exists' }, 'create the user')
    ) as TRPCError;

    expect(err.code).toBe('FORBIDDEN');
  });

  it('prefers not-found over duplicate when an error carries both', () => {
    const err = caught(() =>
      mapUserMgmtError({ codeName: 'UserNotFound', message: 'already exists' }, 'update the user')
    ) as TRPCError;

    expect(err.code).toBe('NOT_FOUND');
  });
});
