/**
 * `createAtlasRouter`'s two network procedures: `discoverProject` and `saveCredentials`.
 *
 * `tests/integration/routers/atlas.integration.test.ts` pins the rest of this router through `createTestApp`.
 * That file cannot reach these two, because `api.ts` builds the router with no client factory.
 * Here `createAtlasRouter` is called directly with a fake factory (`AtlasDeps.atlasClientFactory`),
 * so no socket is involved and a database or a Mongo container would add nothing.
 *
 * The cases that matter most:
 *
 *  - **`toStoredConfig` writes the right shape for the right arm.** It stops a saved service
 *    account from keeping the private key it replaced.
 *  - **`readSecretExpiry` never throws.** Listing service accounts needs Project Owner, which the
 *    account usually lacks, so a 403 is the common outcome. It arrives after the credentials are
 *    validated, so it must not fail the save.
 *  - **`runAtlas` maps only `AtlasApiError`** and rethrows everything else untouched, so
 *    `saveCredentials`'s own NOT_FOUND is not rewritten into an Atlas-shaped message.
 */

import { describe, expect, it } from 'bun:test';
import type { AtlasConfigState } from '@shared/types';
import type { AtlasApiConfig } from '@sidecar/connections/connectionsModel';
import { createAtlasRouter } from '@sidecar/providers/mongodb/atlas/atlas';
import {
  type AtlasApiClient,
  AtlasApiError,
  type AtlasCredentials
} from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import type { AtlasCredentialStore } from '@sidecar/providers/mongodb/atlas/atlasCredentialStore';
import type { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

const ATLAS_URI = 'mongodb+srv://cluster0.abcde.mongodb.net';
const HOST = 'cluster0.abcde.mongodb.net';
const CONN = 'conn-1';

/** A cluster row as `atlasDiscovery` reads it: matched on `connectionStrings.standardSrv`. */
function cluster(name: string, host = HOST) {
  return { name, connectionStrings: { standardSrv: `mongodb+srv://${host}` } };
}

interface Harness {
  caller: ReturnType<ReturnType<typeof createCallerFactory>>;
  /** Every path `list()` was asked for, in order. */
  paths: string[];
  /** The credentials each `makeClient` call was handed, in order. */
  credentials: AtlasCredentials[];
  /** What `atlasCredentialStore.set` was last given. */
  stored: () => { id: string; config: AtlasApiConfig } | undefined;
}

/**
 * The router, built over a fake Atlas client that answers from `routes` and a credential store
 * that keeps its last write in memory.
 *
 * `routes` maps an exact Admin API path to its rows; an unlisted path answers `[]`, which is what
 * Atlas does for a project with no flex clusters and is what `safeListClusters` swallows. A path
 * mapped to an `Error` throws it, which is how the 401/403 arms are reached.
 */
function harness(options: {
  routes?: Record<string, unknown[] | Error>;
  connectionUri?: string | null;
}): Harness {
  const routes = options.routes ?? {};
  const paths: string[] = [];
  const credentials: AtlasCredentials[] = [];
  let stored: { id: string; config: AtlasApiConfig } | undefined;

  const client = {
    list: async (path: string) => {
      paths.push(path);
      const answer = routes[path];
      if (answer instanceof Error) throw answer;
      return answer ?? [];
    }
  } as unknown as AtlasApiClient;

  const connectionService = {
    getById: async (id: string) =>
      options.connectionUri === null ? undefined : { id, uri: options.connectionUri ?? ATLAS_URI }
  } as unknown as ConnectionService;

  const atlasCredentialStore = {
    get: async () => stored?.config,
    set: async (id: string, config: AtlasApiConfig) => {
      stored = { id, config };
    },
    clear: async () => {
      stored = undefined;
    }
  } as unknown as AtlasCredentialStore;

  const router = createAtlasRouter({
    connectionService,
    features: { atlas: atlasCredentialStore },
    providerOf: async () => 'mongodb',
    atlasClientFactory: (creds) => {
      credentials.push(creds);
      return client;
    }
  });

  return {
    caller: createCallerFactory(router)({}) as never,
    paths,
    credentials,
    stored: () => stored
  };
}

/**
 * The two procedures under test, named with their real result types.
 *
 * The caller comes from a locally composed router rather than `appRouter`, so tRPC's inference
 * does not reach it. Spelling the results out lets the compiler check that a field such as
 * `state.clusterName` exists.
 */
type DiscoverResult = {
  found: boolean;
  projectId?: string;
  projectName?: string;
  clusterName?: string;
};

function atlas(h: Harness) {
  return h.caller as unknown as {
    discoverProject: (input: Record<string, unknown>) => Promise<DiscoverResult>;
    saveCredentials: (input: Record<string, unknown>) => Promise<AtlasConfigState>;
  };
}

const KEY_PAIR = { publicKey: 'PUBKEY', privateKey: 'super-secret-private-key' };
const SERVICE_ACCOUNT = {
  authType: 'service-account' as const,
  clientId: 'mdb_sa_id_abc',
  clientSecret: 'super-secret-client-secret'
};

describe('atlas router — discoverProject', () => {
  it('reports the project and cluster it matched the SRV host against', async () => {
    const h = harness({
      routes: {
        '/groups': [{ id: 'proj-123', name: 'Production' }],
        '/groups/proj-123/clusters': [cluster('cluster0')]
      }
    });

    expect(await atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })).toEqual({
      found: true,
      projectId: 'proj-123',
      projectName: 'Production',
      clusterName: 'cluster0'
    });
  });

  /**
   * The procedure fails softly on purpose: the renderer's fallback is a Project ID text box, and it
   * only appears because this answered `found: false` rather than throwing.
   */
  it('reports found:false when no project holds the host, without throwing', async () => {
    const h = harness({
      routes: {
        '/groups': [{ id: 'proj-123' }],
        '/groups/proj-123/clusters': [cluster('other', 'somewhere-else.mongodb.net')]
      }
    });

    expect(await atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })).toEqual({
      found: false
    });
  });

  it('matches a flex cluster, not just a standard one', async () => {
    const h = harness({
      routes: {
        '/groups': [{ id: 'proj-123' }],
        '/groups/proj-123/flexClusters': [cluster('flex0')]
      }
    });

    expect((await atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })).clusterName).toBe(
      'flex0'
    );
  });

  /**
   * `toCredentials`, the API-key arm. The factory gets a Digest credential and nothing from the
   * service-account arm leaks into it. A wrong arm authenticates the wrong way against a live Atlas
   * and fails with a message nobody can trace back to this function.
   */
  it('hands the client an api-key credential when given a key pair', async () => {
    const h = harness({ routes: { '/groups': [] } });

    await atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR });

    expect(h.credentials).toEqual([
      { authType: 'api-key', publicKey: 'PUBKEY', privateKey: 'super-secret-private-key' }
    ]);
  });

  /** `toCredentials`, the other arm, including that `authType` survives the round trip. */
  it('hands the client a service-account credential when given client credentials', async () => {
    const h = harness({ routes: { '/groups': [] } });

    await atlas(h).discoverProject({ connectionId: CONN, ...SERVICE_ACCOUNT });

    expect(h.credentials).toEqual([
      {
        authType: 'service-account',
        clientId: 'mdb_sa_id_abc',
        clientSecret: 'super-secret-client-secret'
      }
    ]);
  });

  /**
   * `runAtlas`'s mapping arm. 401 is the one a user hits by pasting a key wrong, so both the code
   * and the hint are asserted: a bare "rejects" would pass on the raw `AtlasApiError` escaping.
   */
  it('maps an Atlas 401 onto UNAUTHORIZED with the action in the message', async () => {
    const h = harness({
      routes: { '/groups': new AtlasApiError(401, 'Unauthorized', 'UNAUTHORIZED', 'bad digest') }
    });

    const err = await rejection<{ code?: string; message?: string }>(
      atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })
    );

    expect(err.code).toBe('UNAUTHORIZED');
    expect(err.message).toContain('auto-detect the Atlas project');
    expect(err.message).toContain('Check the Atlas API public/private key.');
  });

  it('maps an Atlas 403 onto FORBIDDEN with the IP access-list hint', async () => {
    const h = harness({
      routes: { '/groups': new AtlasApiError(403, 'Forbidden', 'FORBIDDEN', 'IP not allowed') }
    });

    const err = await rejection<{ code?: string; message?: string }>(
      atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })
    );

    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toContain('access list');
  });

  /**
   * `runAtlas`'s other arm. It is a type check rather than a catch-all because a non-Atlas failure
   * must reach the tRPC error formatter unchanged. Rewriting it would put "Could not auto-detect
   * the Atlas project: …" in front of, say, a DNS failure.
   */
  it('rethrows a non-Atlas error untouched', async () => {
    const h = harness({ routes: { '/groups': new TypeError('fetch failed') } });

    const err = await rejection<{ name?: string; message?: string }>(
      atlas(h).discoverProject({ connectionId: CONN, ...KEY_PAIR })
    );

    expect(err.message).toBe('fetch failed');
    expect(err.message).not.toContain('auto-detect');
  });

  it('rejects an unknown connection with NOT_FOUND before making any call', async () => {
    const h = harness({ connectionUri: null });

    const err = await rejection<{ code?: string }>(
      atlas(h).discoverProject({ connectionId: 'nope', ...KEY_PAIR })
    );

    expect(err.code).toBe('NOT_FOUND');
    expect(h.paths).toEqual([]);
  });
});

describe('atlas router — saveCredentials', () => {
  it('auto-detects the project when none was given, and stores what it found', async () => {
    const h = harness({
      routes: {
        '/groups': [{ id: 'proj-123', name: 'Production' }],
        '/groups/proj-123/clusters': [cluster('cluster0')]
      }
    });

    expect(await atlas(h).saveCredentials({ connectionId: CONN, ...KEY_PAIR })).toEqual({
      configured: true,
      authType: 'api-key',
      projectId: 'proj-123',
      clusterName: 'cluster0'
    });
    expect(h.stored()).toEqual({
      id: CONN,
      config: {
        authType: 'api-key',
        publicKey: 'PUBKEY',
        privateKey: 'super-secret-private-key',
        projectId: 'proj-123',
        clusterName: 'cluster0'
      }
    });
  });

  /**
   * The manual-entry path. It must not enumerate `/groups`: that call is expensive, which is why
   * the Project ID box exists, and a key scoped to a single project is forbidden from making it.
   */
  it('trusts an explicit projectId and never enumerates every project', async () => {
    const h = harness({
      routes: { '/groups/proj-explicit/clusters': [cluster('cluster0')] }
    });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-explicit',
      ...KEY_PAIR
    });

    expect(state.projectId).toBe('proj-explicit');
    expect(state.clusterName).toBe('cluster0');
    expect(h.paths).not.toContain('/groups');
  });

  /**
   * `findClusterName` is best-effort: the project exists and the credentials work, but the cluster
   * may be one this key cannot see. The save goes through with no cluster name, and the stored
   * config omits the key rather than storing `undefined`.
   */
  it('saves without a cluster name when the explicit project holds no matching cluster', async () => {
    const h = harness({
      routes: { '/groups/proj-explicit/clusters': [cluster('elsewhere', 'x.mongodb.net')] }
    });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-explicit',
      ...KEY_PAIR
    });

    expect(state.projectId).toBe('proj-explicit');
    expect(state.clusterName).toBeUndefined();
    expect(Object.keys(h.stored()?.config ?? {})).not.toContain('clusterName');
  });

  /**
   * Failed auto-detection is NOT_FOUND, and the message has to name the fallback, because it is the
   * only place the user is told the Project ID box exists.
   */
  it('fails with NOT_FOUND, pointing at manual entry, when auto-detection finds nothing', async () => {
    const h = harness({ routes: { '/groups': [] } });

    const err = await rejection<{ code?: string; message?: string }>(
      atlas(h).saveCredentials({ connectionId: CONN, ...KEY_PAIR })
    );

    expect(err.code).toBe('NOT_FOUND');
    expect(err.message).toContain('Project ID');
    expect(h.stored()).toBeUndefined();
  });

  /**
   * That NOT_FOUND is thrown inside `runAtlas`. It is a `TRPCError`, not an `AtlasApiError`, so it
   * must come out with its own code and sentence. The message assertion above proves that
   * `mapAtlasApiError` did not rewrite it.
   */
  it('does not let runAtlas rewrite its own NOT_FOUND into an Atlas error', async () => {
    const h = harness({ routes: { '/groups': [] } });

    const err = await rejection<{ message?: string }>(
      atlas(h).saveCredentials({ connectionId: CONN, ...KEY_PAIR })
    );

    expect(err.message).not.toContain('Could not validate the Atlas credentials');
  });

  it('maps an Atlas 403 during validation and stores nothing', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': new AtlasApiError(403, 'Forbidden', 'FORBIDDEN', 'no access')
      }
    });

    const err = await rejection<{ code?: string; message?: string }>(
      atlas(h).saveCredentials({ connectionId: CONN, projectId: 'proj-123', ...KEY_PAIR })
    );

    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toContain('validate the Atlas credentials');
    expect(h.stored()).toBeUndefined();
  });

  it('rejects an unknown connection with NOT_FOUND', async () => {
    const h = harness({ connectionUri: null });

    const err = await rejection<{ code?: string }>(
      atlas(h).saveCredentials({ connectionId: 'nope', ...KEY_PAIR })
    );

    expect(err.code).toBe('NOT_FOUND');
  });
});

describe('atlas router — saveCredentials for a service account', () => {
  const withExpiry = (expiresAt: unknown) => ({
    '/groups/proj-123/clusters': [cluster('cluster0')],
    '/groups/proj-123/serviceAccounts': [{ clientId: 'mdb_sa_id_abc', secrets: [{ expiresAt }] }]
  });

  it('stores the client credentials with the project, cluster and secret expiry', async () => {
    const h = harness({ routes: withExpiry('2027-01-31T00:00:00.000Z') });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-123',
      ...SERVICE_ACCOUNT
    });

    expect(state).toEqual({
      configured: true,
      authType: 'service-account',
      projectId: 'proj-123',
      clusterName: 'cluster0',
      secretExpiresAt: '2027-01-31T00:00:00.000Z'
    });
    expect(h.stored()?.config).toEqual({
      authType: 'service-account',
      clientId: 'mdb_sa_id_abc',
      clientSecret: 'super-secret-client-secret',
      projectId: 'proj-123',
      clusterName: 'cluster0',
      secretExpiresAt: '2027-01-31T00:00:00.000Z'
    });
  });

  /**
   * The stored config is the whole column, because the store replaces rather than merges. A
   * service-account save that also wrote key-pair fields would leave a private key on disk for a
   * connection the user believes has moved off one.
   */
  it('writes no key-pair fields alongside the service account', async () => {
    const h = harness({ routes: withExpiry('2027-01-31T00:00:00.000Z') });

    await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-123',
      ...SERVICE_ACCOUNT
    });

    const keys = Object.keys(h.stored()?.config ?? {});
    expect(keys).not.toContain('publicKey');
    expect(keys).not.toContain('privateKey');
  });

  /** …and the same in reverse: an API-key save must not invent an expiry or a client id. */
  it('writes no service-account fields alongside a key pair', async () => {
    const h = harness({ routes: { '/groups/proj-123/clusters': [cluster('cluster0')] } });

    await atlas(h).saveCredentials({ connectionId: CONN, projectId: 'proj-123', ...KEY_PAIR });

    const keys = Object.keys(h.stored()?.config ?? {});
    expect(keys).not.toContain('clientId');
    expect(keys).not.toContain('clientSecret');
    expect(keys).not.toContain('secretExpiresAt');
    expect(h.paths).not.toContain('/groups/proj-123/serviceAccounts');
  });

  /**
   * The furthest date, not the first. An account with a rotated secret holds both the old and the
   * new one, and the old date would read as "expiring in three days" for access that is not ending.
   */
  it('takes the furthest expiry when the account holds several secrets', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': [cluster('cluster0')],
        '/groups/proj-123/serviceAccounts': [
          {
            clientId: 'mdb_sa_id_abc',
            secrets: [
              { expiresAt: '2026-09-01T00:00:00.000Z' },
              { expiresAt: '2027-06-01T00:00:00.000Z' },
              { expiresAt: '2026-12-01T00:00:00.000Z' }
            ]
          }
        ]
      }
    });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-123',
      ...SERVICE_ACCOUNT
    });

    expect(state.secretExpiresAt).toBe('2027-06-01T00:00:00.000Z');
  });

  /**
   * The case the function is built around: listing service accounts needs Project Owner, the
   * account will often not have it, and this call happens AFTER the credentials were proven to
   * work. A 403 here has to cost the expiry date and nothing else.
   */
  it('still saves when Atlas refuses to list service accounts', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': [cluster('cluster0')],
        '/groups/proj-123/serviceAccounts': new AtlasApiError(403, 'Forbidden')
      }
    });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-123',
      ...SERVICE_ACCOUNT
    });

    expect(state.configured).toBe(true);
    expect(state.secretExpiresAt).toBeUndefined();
    expect(Object.keys(h.stored()?.config ?? {})).not.toContain('secretExpiresAt');
  });

  it('omits the expiry when no row matches this client id', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': [cluster('cluster0')],
        '/groups/proj-123/serviceAccounts': [
          { clientId: 'someone-else', secrets: [{ expiresAt: '2027-01-31T00:00:00.000Z' }] }
        ]
      }
    });

    const state = await atlas(h).saveCredentials({
      connectionId: CONN,
      projectId: 'proj-123',
      ...SERVICE_ACCOUNT
    });

    expect(state.secretExpiresAt).toBeUndefined();
  });

  it('omits the expiry when the matching account reports no secrets at all', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': [cluster('cluster0')],
        '/groups/proj-123/serviceAccounts': [{ clientId: 'mdb_sa_id_abc' }]
      }
    });

    expect(
      (
        await atlas(h).saveCredentials({
          connectionId: CONN,
          projectId: 'proj-123',
          ...SERVICE_ACCOUNT
        })
      ).secretExpiresAt
    ).toBeUndefined();
  });

  /**
   * Every field in the response is optional and none of it is ours, so an unparseable date must
   * degrade to "no date known". Storing `"soon"`, or the `NaN` a naive `Date.parse` sort produces,
   * would put a permanent expiry warning on a working account.
   */
  it('degrades an unparseable expiry to no date rather than storing it', async () => {
    const h = harness({ routes: withExpiry('not a date') });

    expect(
      (
        await atlas(h).saveCredentials({
          connectionId: CONN,
          projectId: 'proj-123',
          ...SERVICE_ACCOUNT
        })
      ).secretExpiresAt
    ).toBeUndefined();
  });

  it('ignores a non-string expiry', async () => {
    const h = harness({ routes: withExpiry(1780000000000) });

    expect(
      (
        await atlas(h).saveCredentials({
          connectionId: CONN,
          projectId: 'proj-123',
          ...SERVICE_ACCOUNT
        })
      ).secretExpiresAt
    ).toBeUndefined();
  });

  /** One unparseable secret must not take a good one down with it. */
  it('keeps the parseable expiry when a sibling secret is junk', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': [cluster('cluster0')],
        '/groups/proj-123/serviceAccounts': [
          {
            clientId: 'mdb_sa_id_abc',
            secrets: [{ expiresAt: 'whenever' }, { expiresAt: '2027-06-01T00:00:00.000Z' }]
          }
        ]
      }
    });

    expect(
      (
        await atlas(h).saveCredentials({
          connectionId: CONN,
          projectId: 'proj-123',
          ...SERVICE_ACCOUNT
        })
      ).secretExpiresAt
    ).toBe('2027-06-01T00:00:00.000Z');
  });

  /** The expiry read comes after validation: a save that never validated never asks for one. */
  it('does not ask for an expiry when validation already failed', async () => {
    const h = harness({
      routes: {
        '/groups/proj-123/clusters': new AtlasApiError(401, 'Unauthorized')
      }
    });

    await rejection(
      atlas(h).saveCredentials({ connectionId: CONN, projectId: 'proj-123', ...SERVICE_ACCOUNT })
    );

    expect(h.paths).not.toContain('/groups/proj-123/serviceAccounts');
  });
});
