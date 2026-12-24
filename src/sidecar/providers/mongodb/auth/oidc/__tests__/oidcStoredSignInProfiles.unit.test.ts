import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import {
  OidcStoredSignIns,
  type StoredOidcSignIn
} from '@sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns';
import type { ConnectionProfile } from '@sidecar/providers/mongodb/catalog/connectionService';
import { addConnection, deleteConnection, editConnection } from '@tests/helpers/app/profileRoutes';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The stored MONGODB-OIDC sign-in on the profile paths: a delete takes it, a save that repoints
 * the profile, changes the username hint, leaves OIDC or turns "Stay signed in" off removes it, a
 * rename and a timeout keep it, a second profile made from the same input has none, Sign Out
 * removes it, and no profile read, tRPC or MCP, shows the token.
 */

const TOKEN = 'SECRET-STORED-REFRESH-TOKEN';
const URI = 'mongodb://db.example.com:27017/?directConnection=true';

const OIDC_PROFILE = {
  name: 'OIDC prod',
  uri: URI,
  connectionMode: 'form' as const,
  host: 'db.example.com',
  port: 27017,
  authMethod: 'oidc' as const,
  username: 'alice',
  oidcRedirectUri: 'http://localhost:27097/redirect',
  timeout: 10000
};

describe('the stored OIDC sign-in on the profile paths', () => {
  let app: TestApp;
  let stored: OidcStoredSignIns;
  let profile: ConnectionProfile;

  const signIn: StoredOidcSignIn = {
    issuer: 'https://idp.example.com/realm',
    clientId: 'monghoul',
    username: 'alice',
    redirectUri: 'http://localhost:27097/redirect',
    refreshToken: TOKEN
  };
  const storedFor = async (id: string) => {
    await stored.idle();
    return (await stored.read(id))?.refreshToken ?? null;
  };
  const kvRows = () =>
    app.sqlite.query("SELECT key FROM kv WHERE key LIKE 'oidc.signIn:%'").all() as {
      key: string;
    }[];

  beforeEach(async () => {
    app = await createTestApp('oidc-stored-profiles');
    stored = new OidcStoredSignIns({ db: app.db, getSecrets: app.getSecrets });
    profile = await addConnection(app, OIDC_PROFILE);
    await stored.save(profile.id, signIn);
    expect(await storedFor(profile.id)).toBe(TOKEN);
  });

  afterEach(() => app.cleanup());

  type Payload = Parameters<typeof editConnection>[1];
  const save = (fields: Partial<Payload>) =>
    editConnection(app.caller, { id: profile.id, ...OIDC_PROFILE, ...fields });

  it('a delete takes it with the profile', async () => {
    await deleteConnection(app.caller, { id: profile.id });

    expect(kvRows()).toEqual([]);
  });

  it("the repository's delete takes it in the row's own transaction, with no runtime", async () => {
    await new ConnectionsRepository(app.db, app.getSecrets).delete(profile.id, 'keep');

    expect(kvRows()).toEqual([]);
  });

  it('a save that changes the server address removes it', async () => {
    await save({ host: 'other.example.com', uri: 'mongodb://other.example.com:27017/' });

    expect(await storedFor(profile.id)).toBeNull();
    expect(kvRows()).toEqual([]);
  });

  it('a save that changes the username hint removes it', async () => {
    await save({ username: 'bob' });

    expect(kvRows()).toEqual([]);
  });

  it('a save that leaves OIDC removes it', async () => {
    await save({ authMethod: 'none', username: undefined });

    expect(kvRows()).toEqual([]);
  });

  it('a save that turns "Stay signed in" off removes it at once', async () => {
    await save({ oidcStaySignedIn: false });

    expect(kvRows()).toEqual([]);
  });

  it('a rename and a new timeout keep it', async () => {
    await save({ name: 'OIDC renamed' });
    await save({ name: 'OIDC renamed', timeout: 20000 });
    await app.caller.providerProfiles.updateDisplay({ connectionId: profile.id, color: '#ff0000' });

    expect(await storedFor(profile.id)).toBe(TOKEN);
  });

  it('a second profile made from the same input carries no sign-in', async () => {
    const copy = await addConnection(app, { ...OIDC_PROFILE, name: 'OIDC copy' });

    expect(await storedFor(copy.id)).toBeNull();
    expect(kvRows().map((row) => row.key)).toEqual([`oidc.signIn:${profile.id}`]);
  });

  it('Sign Out removes it', async () => {
    await app.caller.connectionTree.oidcSignOut({ connectionId: profile.id });

    expect(kvRows()).toEqual([]);
  });

  it('no profile read shows the token: tRPC, the decoded profile and the MCP list', async () => {
    const mcp = await app.connectMCP();
    const answers = JSON.stringify([
      await app.caller.providerProfiles.get({ connectionId: profile.id }),
      await app.caller.providerProfiles.list(),
      await app.profiles(),
      await mcp.callTool({ name: 'profile_list', arguments: {} })
    ]);

    expect(answers).toContain(profile.id);
    expect(answers).not.toContain(TOKEN);
    expect(answers).not.toContain('oidc.signIn');
  });
});
