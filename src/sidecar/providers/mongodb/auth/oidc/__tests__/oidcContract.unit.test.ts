import { describe, expect, it } from 'bun:test';
import {
  OIDC_DEFAULT_REDIRECT_URI,
  OIDC_NO_PASSWORD_TEXT,
  oidcRedirectUriProblem
} from '@shared/oidcSignIn';
import {
  fromMongoProfileInput,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import { packAuthConfig, toConnectionData } from '@sidecar/connections/connectionSerialization';
import { mongoProfileInputSchema } from '@sidecar/providers/profile/profileInputSchema';

/** The MONGODB-OIDC auth method's stored fields and its input rules. */

const OIDC_PAYLOAD = {
  name: 'Atlas OIDC',
  uri: 'mongodb://db.example:27017',
  connectionMode: 'form' as const,
  authMethod: 'oidc' as const,
  username: 'alice@example.com',
  oidcRedirectUri: 'http://127.0.0.1:27100/callback',
  oidcTrustServer: true,
  oidcStaySignedIn: false
};

describe('the Redirect URI rule', () => {
  it('takes a loopback http address with an explicit port from 1024 to 65535', () => {
    for (const uri of [
      OIDC_DEFAULT_REDIRECT_URI,
      'http://127.0.0.1:1024/redirect',
      'http://[::1]:65535/a/b',
      'http://localhost:27097/'
    ]) {
      expect(oidcRedirectUriProblem(uri)).toBeNull();
    }
  });

  it('refuses https, another host, no port, a low or high port, a query and a fragment', () => {
    for (const uri of [
      'https://localhost:27097/redirect',
      'http://example.com:27097/redirect',
      'http://192.168.1.4:27097/redirect',
      'http://localhost/redirect',
      'http://localhost:80/redirect',
      'http://localhost:1023/redirect',
      'http://localhost:65536/redirect',
      'http://localhost:27097/redirect?x=1',
      'http://localhost:27097/redirect?',
      'http://localhost:27097/redirect#top',
      'http://user@localhost:27097/redirect',
      'localhost:27097/redirect',
      ''
    ]) {
      expect(oidcRedirectUriProblem(uri)).toContain('loopback http address');
    }
  });
});

describe('the OIDC profile input', () => {
  it('maps to a valid input and back with nothing lost', () => {
    const input = toMongoProfileInput(OIDC_PAYLOAD);

    expect(input.native.auth).toMatchObject({
      authMethod: 'oidc',
      oidcRedirectUri: 'http://127.0.0.1:27100/callback',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    });
    expect(mongoProfileInputSchema.safeParse(input).success).toBe(true);
    expect(fromMongoProfileInput(input)).toEqual(OIDC_PAYLOAD);
  });

  it('leaves each setting null when the payload has none', () => {
    const input = toMongoProfileInput({ name: 'Bare', uri: 'mongodb://h', authMethod: 'oidc' });

    expect(input.native.auth.oidcRedirectUri).toBeNull();
    expect(input.native.auth.oidcTrustServer).toBeNull();
    expect(input.native.auth.oidcStaySignedIn).toBeNull();
    expect(mongoProfileInputSchema.safeParse(input).success).toBe(true);
  });

  it('refuses a Redirect URI that is not a loopback http address, with the rule', () => {
    const input = toMongoProfileInput({
      ...OIDC_PAYLOAD,
      oidcRedirectUri: 'https://app.example/cb'
    });
    const result = mongoProfileInputSchema.safeParse(input);

    expect(result.success).toBe(false);
    const issue = result.error?.issues.find(
      (each) => each.path.join('.') === 'native.auth.oidcRedirectUri'
    );
    expect(issue?.message).toContain('loopback http address');
  });

  it('refuses a password with OIDC, with a sentence that says OIDC takes none', () => {
    const input = toMongoProfileInput({ ...OIDC_PAYLOAD, password: 'hunter2' });
    const result = mongoProfileInputSchema.safeParse(input);

    expect(result.success).toBe(false);
    const issue = result.error?.issues.find((each) => each.path.join('.') === 'secrets.password');
    expect(issue?.message).toBe(OIDC_NO_PASSWORD_TEXT);
    expect(OIDC_NO_PASSWORD_TEXT).toContain('OIDC takes no password');
  });

  it('refuses an unknown key in the auth object, as for every method', () => {
    const input = toMongoProfileInput(OIDC_PAYLOAD) as unknown as {
      native: { auth: Record<string, unknown> };
    };
    input.native.auth['oidcClientSecret'] = 'x';

    expect(mongoProfileInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('the stored OIDC settings', () => {
  it('pack into auth_config and unpack to the same flat fields', () => {
    const packed = packAuthConfig(OIDC_PAYLOAD);

    expect(packed).toMatchObject({
      method: 'oidc',
      username: 'alice@example.com',
      oidcRedirectUri: 'http://127.0.0.1:27100/callback',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    });
    const secrets = { tryDecrypt: (value: string) => value } as never;
    const data = toConnectionData({ id: 'c1', uri: OIDC_PAYLOAD.uri, authConfig: packed }, secrets);
    expect(data).toMatchObject({
      authMethod: 'oidc',
      oidcRedirectUri: 'http://127.0.0.1:27100/callback',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    });
  });

  it('a profile of another method stores none of them', () => {
    const packed = packAuthConfig({ authMethod: 'scram-sha-256', username: 'app' });

    expect(Object.keys(packed ?? {}).filter((key) => key.startsWith('oidc'))).toEqual([]);
  });
});
