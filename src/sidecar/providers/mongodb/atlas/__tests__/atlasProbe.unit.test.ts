import { describe, expect, it } from 'bun:test';
import {
  type AtlasApiClient,
  AtlasApiError,
  isServiceAccount
} from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import {
  type AtlasClientFactory,
  atlasErrorMessage,
  classifyAtlasError,
  isAtlasHost,
  probeAtlasConnection
} from '@sidecar/providers/mongodb/atlas/atlasProbe';

/**
 * `probeAtlasConnection` answers the question the User Management panel asks before it shows
 * anything: is this an Atlas cluster, are credentials stored, and do they work? Its two
 * short-circuits keep the app from making an authenticated API call for every non-Atlas
 * connection in the sidebar, and its catch turns an Atlas 403 into a sentence a user can act on.
 *
 * `atlasDiscovery.unit.test.ts` covers `findClusterName` and `resolveProject`. This file injects a fake
 * client, so only the probe's own branching runs, with no network.
 */

/**
 * A client factory that answers `list` from a canned map, recording the credentials it saw.
 *
 * `AtlasCredentials` is a union, so the recorded shape is narrowed. The probe only builds the
 * API-key arm, because it is handed a stored config. Recording `undefined` for a key pair that is
 * there would make these assertions weaker.
 */
function fakeFactory(responses: Record<string, unknown[]> | Error) {
  const seen: Array<{ publicKey: string; privateKey: string }> = [];
  const factory: AtlasClientFactory = (creds) => {
    if (isServiceAccount(creds)) throw new Error('the probe should not build a bearer client here');
    seen.push({ publicKey: creds.publicKey, privateKey: creds.privateKey });
    return {
      list: async (path: string) => {
        if (responses instanceof Error) throw responses;
        return responses[path] ?? [];
      }
    } as unknown as AtlasApiClient;
  };
  return { factory, seen };
}

const ATLAS_URI = 'mongodb+srv://cluster0.abcde.mongodb.net';
const FULL_CFG = {
  authType: 'api-key' as const,
  publicKey: 'PUB',
  privateKey: 'PRIV',
  projectId: 'proj-1',
  clusterName: 'stored-name'
};

describe('isAtlasHost', () => {
  it('recognises an Atlas SRV host', () => {
    expect(isAtlasHost('mongodb+srv://cluster0.abcde.mongodb.net')).toBe(true);
  });

  it('recognises a non-SRV Atlas shard host', () => {
    expect(isAtlasHost('mongodb://cluster0-shard-00-00.abcde.mongodb.net:27017')).toBe(true);
  });

  it('rejects a local host', () => {
    expect(isAtlasHost('mongodb://localhost:27017')).toBe(false);
  });

  it('rejects a self-hosted domain', () => {
    expect(isAtlasHost('mongodb://mongo.internal.example.com:27017')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isAtlasHost('mongodb+srv://Cluster0.ABCDE.MongoDB.NET')).toBe(true);
  });

  /**
   * The fallback arm reads the authority, host by host. Matching the whole URI would find the
   * substring anywhere: a database name, a query parameter, a password, a lookalike domain.
   */
  it('ignores the substring when it appears outside the host', () => {
    // A database literally named "mongodb.net" on a local server.
    expect(isAtlasHost('mongodb://localhost:27017/mongodb.net')).toBe(false);
    // The substring in a query parameter.
    expect(isAtlasHost('mongodb://localhost:27017/?appName=mongodb.net')).toBe(false);
    // A lookalike domain that merely starts with the string.
    expect(isAtlasHost('mongodb://mongodb.net.evil.example.com:27017')).toBe(false);
    // And in a password.
    expect(isAtlasHost('mongodb://user:mongodb.net@db.example.com:27017')).toBe(false);
  });

  /**
   * The reason the fallback exists at all: `parseUri` uses `new URL`, which rejects a
   * comma-separated seed list and degrades to `localhost`.
   */
  it('still matches a multi-host seed list the URL parser cannot read', () => {
    expect(
      isAtlasHost(
        'mongodb://cluster0-shard-00-00.ab12c.mongodb.net:27017,cluster0-shard-00-01.ab12c.mongodb.net:27017/db'
      )
    ).toBe(true);
    expect(
      isAtlasHost(
        'mongodb://user:pw@cluster0-shard-00-00.ab12c.mongodb.net:27017,cluster0-shard-00-01.ab12c.mongodb.net:27017/db'
      )
    ).toBe(true);
    expect(isAtlasHost('mongodb://a.example.com:27017,b.example.com:27017/db')).toBe(false);
  });

  it('does not match a host that only ends in .net', () => {
    expect(isAtlasHost('mongodb://db.example.net:27017')).toBe(false);
  });
});

describe('classifyAtlasError', () => {
  it('classifies the three statuses it knows', () => {
    expect(classifyAtlasError(new AtlasApiError(401, 'x'))).toBe('unauthorized');
    expect(classifyAtlasError(new AtlasApiError(403, 'x'))).toBe('forbidden');
    expect(classifyAtlasError(new AtlasApiError(404, 'x'))).toBe('not-found');
  });

  it('falls back to unknown for any other Atlas status', () => {
    expect(classifyAtlasError(new AtlasApiError(500, 'x'))).toBe('unknown');
    expect(classifyAtlasError(new AtlasApiError(429, 'x'))).toBe('unknown');
  });

  it('falls back to unknown for an error that is not an Atlas error at all', () => {
    expect(classifyAtlasError(new TypeError('fetch failed'))).toBe('unknown');
    expect(classifyAtlasError('a string')).toBe('unknown');
    expect(classifyAtlasError(null)).toBe('unknown');
  });
});

describe('atlasErrorMessage', () => {
  it('explains an unauthorized result in terms of the API keys', () => {
    expect(atlasErrorMessage('unauthorized')).toContain('public and private key');
  });

  it('explains a forbidden result in terms of the IP access list and the role', () => {
    const message = atlasErrorMessage('forbidden');

    expect(message).toContain('access list');
    expect(message).toContain('Project Database Access Admin');
  });

  it('explains a not-found result in terms of the Project ID', () => {
    expect(atlasErrorMessage('not-found')).toContain('Project ID');
  });

  /** The fallback carries the underlying message when there is one, and a generic line when not. */
  it('uses the supplied fallback for an unknown kind', () => {
    expect(atlasErrorMessage('unknown', 'socket hang up')).toBe('socket hang up');
  });

  it('uses a generic line when no fallback is supplied', () => {
    expect(atlasErrorMessage('unknown')).toContain('Could not reach the Atlas Administration API');
  });

  /**
   * The fallback is ignored for the three known kinds. The curated advice always wins over the raw
   * API text, which for a 403 is an opaque "FORBIDDEN" the user cannot act on.
   */
  it('ignores the fallback for a kind it has advice for', () => {
    expect(atlasErrorMessage('forbidden', 'raw api text')).not.toContain('raw api text');
  });
});

describe('probeAtlasConnection', () => {
  describe('short-circuits that make no API call', () => {
    it('reports a non-Atlas connection without building a client', async () => {
      const { factory, seen } = fakeFactory({});

      const result = await probeAtlasConnection('mongodb://localhost:27017', FULL_CFG, factory);

      expect(result).toEqual({ isAtlas: false, configured: false, ok: false });
      expect(seen).toEqual([]);
    });

    it('reports an Atlas connection with no config at all as unconfigured', async () => {
      const { factory, seen } = fakeFactory({});

      const result = await probeAtlasConnection(ATLAS_URI, undefined, factory);

      expect(result).toEqual({ isAtlas: true, configured: false, ok: false });
      expect(seen).toEqual([]);
    });

    /** All three of publicKey / privateKey / projectId are required before a call is worth making. */
    it('treats each missing credential field as unconfigured', async () => {
      const { factory, seen } = fakeFactory({});
      const cases = [
        { ...FULL_CFG, publicKey: '' },
        { ...FULL_CFG, privateKey: '' },
        { ...FULL_CFG, projectId: '' }
      ];

      for (const cfg of cases) {
        expect(await probeAtlasConnection(ATLAS_URI, cfg, factory)).toEqual({
          isAtlas: true,
          configured: false,
          ok: false
        });
      }
      expect(seen).toEqual([]);
    });
  });

  describe('a working credential set', () => {
    it('reports ok with the project and the resolved cluster name', async () => {
      const { factory, seen } = fakeFactory({
        '/groups/proj-1/clusters': [
          {
            name: 'resolved-name',
            connectionStrings: { standardSrv: 'mongodb+srv://cluster0.abcde.mongodb.net' }
          }
        ]
      });

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result).toEqual({
        isAtlas: true,
        configured: true,
        ok: true,
        projectId: 'proj-1',
        clusterName: 'resolved-name'
      });
      expect(seen).toEqual([{ publicKey: 'PUB', privateKey: 'PRIV' }]);
    });

    /**
     * The live lookup wins over the stored name, so a cluster renamed in Atlas corrects itself on
     * the next probe rather than showing a stale label forever.
     */
    it('prefers the live cluster name over the stored one', async () => {
      const { factory } = fakeFactory({
        '/groups/proj-1/clusters': [
          {
            name: 'renamed-in-atlas',
            connectionStrings: { standardSrv: 'mongodb+srv://cluster0.abcde.mongodb.net' }
          }
        ]
      });

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.clusterName).toBe('renamed-in-atlas');
    });

    /**
     * Credentials that authenticate but whose project holds no matching cluster still count as
     * `ok`, because the call succeeded, which is what the probe tests. The stored name is kept so
     * the panel has something to show.
     */
    it('stays ok and falls back to the stored name when no cluster matches', async () => {
      const { factory } = fakeFactory({ '/groups/proj-1/clusters': [] });

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.ok).toBe(true);
      expect(result.clusterName).toBe('stored-name');
    });

    it('reports ok with no cluster name when neither live nor stored is available', async () => {
      const { factory } = fakeFactory({ '/groups/proj-1/clusters': [] });
      const { clusterName: _dropped, ...noName } = FULL_CFG;

      const result = await probeAtlasConnection(ATLAS_URI, noName, factory);

      expect(result.ok).toBe(true);
      expect(result.clusterName).toBeUndefined();
    });
  });

  describe('a failing credential set', () => {
    it('reports a 401 as unauthorized with key advice', async () => {
      const { factory } = fakeFactory(new AtlasApiError(401, 'Unauthorized'));

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.isAtlas).toBe(true);
      expect(result.configured).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.errorKind).toBe('unauthorized');
      expect(result.message).toContain('public and private key');
    });

    it('reports a 403 as forbidden with the access-list advice', async () => {
      const { factory } = fakeFactory(new AtlasApiError(403, 'Forbidden'));

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.errorKind).toBe('forbidden');
      expect(result.message).toContain('access list');
    });

    it('reports a 404 as not-found with the project advice', async () => {
      const { factory } = fakeFactory(new AtlasApiError(404, 'Group not found'));

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.errorKind).toBe('not-found');
      expect(result.message).toContain('Project ID');
    });

    /** A network failure must not escape: the probe is a status read and never throws. */
    it('swallows a network failure and reports it as unknown', async () => {
      const { factory } = fakeFactory(new TypeError('fetch failed'));

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.ok).toBe(false);
      expect(result.errorKind).toBe('unknown');
      expect(result.message).toBe('fetch failed');
    });

    /** The project id is echoed back even on failure, so the panel can show what it tried. */
    it('still reports the project id it attempted', async () => {
      const { factory } = fakeFactory(new AtlasApiError(403, 'Forbidden'));

      const result = await probeAtlasConnection(ATLAS_URI, FULL_CFG, factory);

      expect(result.projectId).toBe('proj-1');
    });

    it('never rejects, whatever the client throws', async () => {
      for (const thrown of [new Error('boom'), 'a string', null, undefined]) {
        const factory: AtlasClientFactory = () =>
          ({
            list: async () => {
              throw thrown;
            }
          }) as unknown as AtlasApiClient;

        await expect(probeAtlasConnection(ATLAS_URI, FULL_CFG, factory)).resolves.toMatchObject({
          ok: false
        });
      }
    });
  });
});
