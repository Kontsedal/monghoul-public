import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as schema from '@sidecar/platform/storage/schema';
import { AtlasCredentialStore } from '@sidecar/providers/mongodb/atlas/atlasCredentialStore';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/**
 * The Atlas router manages a connection's Atlas Administration API credentials. Two of its four
 * procedures (`discoverProject`, `saveCredentials`) exist only to talk to Atlas, and the router
 * `api.ts` builds takes no client factory, so they cannot be driven here without hitting the
 * network. Everything else can, and it is the half that carries the security properties:
 *
 *  - `getConfigState` being WRITE-ONLY about secrets: it reports that a key exists and never
 *    returns it, which is the one guarantee keeping Atlas private keys out of the renderer;
 *
 * Nothing in this file touches the network. The two network procedures are asserted on their
 * input schema only, which is all that can be reached without a live client.
 */
describe('atlas router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('atlas');
  });

  afterEach(() => app.cleanup());

  const ATLAS_URI = 'mongodb+srv://cluster0.abcde.mongodb.net';
  const PLAIN_URI = 'mongodb://localhost:27017';

  /**
   * Writes the `atlas_config` column directly. The repository stores the private key encrypted
   * and `decryptField` passes an unprefixed value through untouched, so a plaintext key here
   * reads back correctly — this is the legacy-row path, used deliberately so the seed does not
   * have to reach for the device id.
   */
  function seedAtlasConfig(
    connectionId: string,
    config: Record<string, unknown> = {
      authType: 'api-key',
      publicKey: 'PUBKEY',
      privateKey: 'super-secret-private-key',
      projectId: 'proj-123',
      clusterName: 'cluster0'
    }
  ) {
    app.db
      .update(schema.connections)
      .set({ atlasConfig: config })
      .where(eq(schema.connections.id, connectionId))
      .run();
  }

  describe('getConfigState', () => {
    it('reports an unconfigured connection', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });

      expect(await app.caller.atlas.getConfigState({ connectionId: id })).toEqual({
        configured: false
      });
    });

    it('reports a configured connection with its project and cluster', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      expect(await app.caller.atlas.getConfigState({ connectionId: id })).toEqual({
        configured: true,
        authType: 'api-key',
        projectId: 'proj-123',
        clusterName: 'cluster0'
      });
    });

    /**
     * The security property this router is built around. `AtlasCredentialStore.get` decrypts the
     * private key in the main process; `getConfigState` must project it away before returning.
     * Asserted over the serialised payload so a key nested anywhere in the response is caught,
     * not just one at a field name this test happened to think of.
     */
    it('never returns the private key', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      const state = await app.caller.atlas.getConfigState({ connectionId: id });

      expect(JSON.stringify(state)).not.toContain('super-secret-private-key');
    });

    /** The public key is not a secret, but it is not part of the state contract either. */
    it('does not return the public key', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      expect(
        JSON.stringify(await app.caller.atlas.getConfigState({ connectionId: id }))
      ).not.toContain('PUBKEY');
    });

    it('omits the cluster name when none was resolved', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id, {
        authType: 'api-key',
        publicKey: 'PUBKEY',
        privateKey: 'k',
        projectId: 'proj-123'
      });

      const state = await app.caller.atlas.getConfigState({ connectionId: id });

      expect(state.configured).toBe(true);
      expect(state.clusterName).toBeUndefined();
    });

    /**
     * `getConfigState` reads the credential store directly rather than going through
     * `requireConnection`, so an unknown id is "not configured" rather than NOT_FOUND. Pinned
     * because it differs from the routes that do look the connection up.
     */
    it('reports an unknown connection as unconfigured rather than throwing', async () => {
      expect(await app.caller.atlas.getConfigState({ connectionId: 'nope' })).toEqual({
        configured: false
      });
    });
  });

  describe('deleteCredentials', () => {
    it('clears a configured connection and reports it unconfigured', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      expect(await app.caller.atlas.deleteCredentials({ connectionId: id })).toEqual({
        configured: false
      });
      expect(await app.caller.atlas.getConfigState({ connectionId: id })).toEqual({
        configured: false
      });
    });

    it('removes the secret from the stored row, not just from the reported state', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      await app.caller.atlas.deleteCredentials({ connectionId: id });

      const row = app.db
        .select({ atlasConfig: schema.connections.atlasConfig })
        .from(schema.connections)
        .where(eq(schema.connections.id, id))
        .get();
      expect(JSON.stringify(row?.atlasConfig ?? null)).not.toContain('super-secret-private-key');
    });

    it('is idempotent', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id);

      await app.caller.atlas.deleteCredentials({ connectionId: id });

      await expect(app.caller.atlas.deleteCredentials({ connectionId: id })).resolves.toEqual({
        configured: false
      });
    });

    it('does not disturb a connection that was never configured', async () => {
      const id = seedConnection(app, { name: 'plain', uri: PLAIN_URI });

      await expect(app.caller.atlas.deleteCredentials({ connectionId: id })).resolves.toEqual({
        configured: false
      });
      expect(await app.profiles()).toHaveLength(1);
    });

    it('leaves a sibling connection’s credentials alone', async () => {
      const keep = seedConnection(app, { name: 'keep', uri: ATLAS_URI });
      const drop = seedConnection(app, { name: 'drop', uri: ATLAS_URI });
      seedAtlasConfig(keep);
      seedAtlasConfig(drop);

      await app.caller.atlas.deleteCredentials({ connectionId: drop });

      expect((await app.caller.atlas.getConfigState({ connectionId: keep })).configured).toBe(true);
    });
  });

  /**
   * Programmatic Service Accounts — the OAuth2 alternative to a Digest key pair.
   *
   * The credential kind is stored, read back and reported; the network half (minting a token,
   * reading the secret's expiry) is `atlasServiceAccount.unit.test.ts`'s job, because `api.ts` builds
   * this router with no injectable client factory. What this file can prove is the part that would
   * break silently: that the SECOND arm round-trips through SQLite with its secret encrypted, that
   * a stored kind survives, and that the config state reports it without leaking anything.
   */
  describe('service-account credentials', () => {
    /**
     * The real store, built over the harness's own `ConnectionsModel`.
     *
     * `createTestApp` exposes no service container, and widening it for this would be a bigger
     * change than the cases need: the store is a thin, stateless wrapper over the model, so
     * constructing it here IS the production construction. It is used only where the ROUTER cannot
     * reach — the write path, which `saveCredentials` owns and which needs a live Atlas call.
     */
    const credentialStore = () => new AtlasCredentialStore(app.mcpModels.connectionsModel);

    const SA_CONFIG = {
      authType: 'service-account',
      clientId: 'mdb_sa_id_abc',
      clientSecret: 'super-secret-client-secret',
      projectId: 'proj-123',
      clusterName: 'cluster0',
      secretExpiresAt: '2027-01-31T00:00:00.000Z'
    };

    it('reports the kind, the project and the secret expiry', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id, SA_CONFIG);

      expect(await app.caller.atlas.getConfigState({ connectionId: id })).toEqual({
        configured: true,
        authType: 'service-account',
        projectId: 'proj-123',
        clusterName: 'cluster0',
        secretExpiresAt: '2027-01-31T00:00:00.000Z'
      });
    });

    it('never returns the client secret', async () => {
      // The same guarantee as the private key one above, for the other arm — and the reason it is
      // a separate case rather than a parameter: a projection written for one arm is exactly what
      // leaks the other.
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id, SA_CONFIG);

      const state = await app.caller.atlas.getConfigState({ connectionId: id });
      expect(JSON.stringify(state)).not.toContain('super-secret-client-secret');
      expect(JSON.stringify(state)).not.toContain('mdb_sa_id_abc');
    });

    it('omits the expiry when Atlas did not tell us one', async () => {
      // Listing service accounts needs Project Owner, which the account often will not have, so
      // "no date" is the common case rather than an error case.
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      const { secretExpiresAt: _omitted, ...withoutExpiry } = SA_CONFIG;
      seedAtlasConfig(id, withoutExpiry);

      const state = await app.caller.atlas.getConfigState({ connectionId: id });
      expect(state.authType).toBe('service-account');
      expect(state.secretExpiresAt).toBeUndefined();
    });

    it('round-trips through the credential store with the secret encrypted', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      await credentialStore().set(id, {
        authType: 'service-account',
        clientId: 'mdb_sa_id_abc',
        clientSecret: 'super-secret-client-secret',
        projectId: 'proj-123',
        secretExpiresAt: '2027-01-31T00:00:00.000Z'
      });

      const raw = app.db
        .select({ atlasConfig: schema.connections.atlasConfig })
        .from(schema.connections)
        .where(eq(schema.connections.id, id))
        .get()?.atlasConfig as Record<string, unknown>;
      // On disk: the id and the expiry in clear, the secret enveloped.
      expect(raw['clientId']).toBe('mdb_sa_id_abc');
      expect(raw['secretExpiresAt']).toBe('2027-01-31T00:00:00.000Z');
      expect(String(raw['clientSecret']).startsWith('$ENC$')).toBe(true);
      expect(raw['clientSecret']).not.toBe('super-secret-client-secret');
      // And no orphan from the other arm.
      expect(raw['privateKey']).toBeUndefined();
      expect(raw['publicKey']).toBeUndefined();

      const readBack = await credentialStore().get(id);
      expect(readBack).toEqual({
        authType: 'service-account',
        clientId: 'mdb_sa_id_abc',
        clientSecret: 'super-secret-client-secret',
        projectId: 'proj-123',
        secretExpiresAt: '2027-01-31T00:00:00.000Z'
      });
    });

    it('leaves no key-pair ciphertext behind when a connection switches kind', async () => {
      // The column is replaced rather than merged. A merge would leave the old private key on disk
      // for a connection the user has moved to a service account — a secret they believe is gone.
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      await credentialStore().set(id, {
        authType: 'api-key',
        publicKey: 'PUBKEY',
        privateKey: 'super-secret-private-key',
        projectId: 'proj-123'
      });
      await credentialStore().set(id, {
        authType: 'service-account',
        clientId: 'mdb_sa_id_abc',
        clientSecret: 'super-secret-client-secret',
        projectId: 'proj-123'
      });

      const raw = JSON.stringify(
        app.db
          .select({ atlasConfig: schema.connections.atlasConfig })
          .from(schema.connections)
          .where(eq(schema.connections.id, id))
          .get()?.atlasConfig
      );
      expect(raw).not.toContain('privateKey');
      expect(raw).not.toContain('PUBKEY');
    });

    it('reads a pre-service-account row as an API key, with no authType at all', async () => {
      // Every row written before this existed. Defaulting the other way would hand the Digest
      // credential to the OAuth arm and fail with an authentication error nobody could explain.
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      seedAtlasConfig(id, {
        publicKey: 'PUBKEY',
        privateKey: 'k',
        projectId: 'proj-123'
      });

      const cfg = await credentialStore().get(id);
      expect(cfg?.authType).toBe('api-key');
      expect(await app.caller.atlas.getConfigState({ connectionId: id })).toEqual({
        configured: true,
        authType: 'api-key',
        projectId: 'proj-123'
      });
    });
  });

  describe('input validation', () => {
    /**
     * Asserted on the CODE, not merely on the fact of a rejection.
     *
     * "Rejects" is satisfied by anything, including the network failure that follows when
     * validation lets an empty credential through — which is how the empty-secret case stayed
     * green with `min(1)` removed. `BAD_REQUEST` is the tRPC code for an input-schema failure, so
     * it is also what makes this file's "nothing here touches the network" claim checkable: the
     * two network procedures are only ever reached with input the schema has already refused.
     */
    async function expectValidationFailure(promise: Promise<unknown>): Promise<void> {
      const error = await rejection<{ code?: string }>(promise);
      expect(error.code).toBe('BAD_REQUEST');
    }

    it('rejects empty Atlas keys before any network call', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });

      await expectValidationFailure(
        app.caller.atlas.saveCredentials({ connectionId: id, publicKey: '', privateKey: 'b' })
      );
      await expectValidationFailure(
        app.caller.atlas.discoverProject({ connectionId: id, publicKey: 'a', privateKey: '' })
      );
    });

    it('rejects an empty client id or secret before any network call', async () => {
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });

      await expectValidationFailure(
        app.caller.atlas.saveCredentials({
          connectionId: id,
          authType: 'service-account',
          clientId: '',
          clientSecret: 'b'
        })
      );
      await expectValidationFailure(
        app.caller.atlas.discoverProject({
          connectionId: id,
          authType: 'service-account',
          clientId: 'a',
          clientSecret: ''
        })
      );
    });

    it('rejects a service account sent with a key pair instead of client credentials', async () => {
      // Neither arm matches, so the union rejects — rather than the `api-key` arm quietly winning
      // and a Digest request going out under a service-account label.
      const id = seedConnection(app, { name: 'atlas', uri: ATLAS_URI });
      // Cast rather than `@ts-expect-error`: the union already makes this uncallable in TS, which
      // is half the protection — the cast is what lets the RUNTIME half be asserted too, since a
      // renderer on a stale build (or the MCP surface) is not type-checked against this schema.
      await expectValidationFailure(
        app.caller.atlas.saveCredentials({
          connectionId: id,
          authType: 'service-account',
          publicKey: 'pub',
          privateKey: 'priv'
        } as never)
      );
    });

    it('rejects a missing connectionId', async () => {
      await rejection(
        // @ts-expect-error — deliberately omitting a required input to drive the schema
        app.caller.atlas.getConfigState({})
      );
    });
  });
});
