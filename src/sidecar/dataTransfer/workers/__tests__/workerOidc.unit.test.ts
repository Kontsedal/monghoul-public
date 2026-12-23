import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import {
  OIDC_JOB_EXPIRED_TEXT,
  OIDC_JOB_REFUSED_TEXT,
  openWorkerClient
} from '@sidecar/dataTransfer/workers/workerClient';
import { parseWorkerData } from '@sidecar/dataTransfer/workers/workerProtocol';
import { JOB_TOKEN_MIN_VALIDITY_MS, nativeConfig } from '@sidecar/dataTransfer/workerTargets';
import { OidcSignInRequiredError } from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import type { OidcTokens } from '@sidecar/providers/mongodb/auth/oidc/oidcFlow';
import { rejection } from '@tests/helpers/rejection';
import type { OIDCCallbackFunction } from 'mongodb';

/**
 * A MONGODB-OIDC profile's worker job: the sidecar ships the store's token as data, never the
 * callback, and the worker's callback answers that token once and then ends the job with a
 * sentence.
 */

const OIDC: ConnectionData = {
  id: 'p1',
  name: 'p1',
  uri: 'mongodb://db.corp:27017',
  authMethod: 'oidc',
  oidcTrustServer: true
} as ConnectionData;

function jobTokens(tokens: OidcTokens) {
  const asked: { profileId: string; minValidityMs: number }[] = [];
  return {
    asked,
    store: {
      tokenForJob: async (profileId: string, minValidityMs: number) => {
        asked.push({ profileId, minValidityMs });
        return tokens;
      }
    }
  };
}

const TOKENS: OidcTokens = {
  accessToken: 'job-token',
  expiresAt: 1_900_000_000_000,
  receivedAt: 1_800_000_000_000,
  refreshToken: 'never-shipped'
};

describe('the OIDC worker target', () => {
  it("ships the store's fresh token as data, and keeps the trusted hosts", async () => {
    const { asked, store } = jobTokens(TOKENS);

    const native = await nativeConfig(OIDC, OIDC.uri, store);

    expect(asked).toEqual([{ profileId: 'p1', minValidityMs: JOB_TOKEN_MIN_VALIDITY_MS }]);
    expect(native.oidc).toEqual({ accessToken: 'job-token', expiresAt: TOKENS.expiresAt });
    expect(native.options['authMechanismProperties']).toEqual({ ALLOWED_HOSTS: ['db.corp'] });
    // Cloneable as a worker gets it, and the refresh token never leaves the sidecar.
    expect(JSON.stringify(structuredClone(native))).not.toContain('never-shipped');
  });

  it('passes the worker protocol check', async () => {
    const native = await nativeConfig(OIDC, OIDC.uri, jobTokens(TOKENS).store);

    expect(() =>
      parseWorkerData({
        workerType: 'generateData',
        taskId: 't1',
        connection: {
          providerId: 'mongodb',
          connectionId: 'p1',
          configRevision: 0,
          nativeConfig: native
        },
        dbName: 'd',
        collectionName: 'c',
        count: 1
      })
    ).not.toThrow();
  });

  it('a job with no store to ask fails with the typed error', async () => {
    expect(await rejection(nativeConfig(OIDC, OIDC.uri))).toBeInstanceOf(OidcSignInRequiredError);
  });
});

describe("the worker's OIDC callback", () => {
  const callbackOf = (expiresAt: number | null): OIDCCallbackFunction => {
    const client = openWorkerClient({
      providerId: 'mongodb',
      connectionId: 'p1',
      configRevision: 0,
      nativeConfig: {
        uri: 'mongodb://db.corp:27017',
        options: { authMechanism: 'MONGODB-OIDC' },
        oidc: { accessToken: 'job-token', expiresAt }
      }
    });
    const properties = (
      client.options as { credentials?: { mechanismProperties: Record<string, unknown> } }
    ).credentials?.mechanismProperties;
    return properties?.['OIDC_CALLBACK'] as OIDCCallbackFunction;
  };

  it('answers the shipped token once, then says the sign-in expired during the job', async () => {
    const callback = callbackOf(Date.now() - 1000);

    expect(await callback({} as never)).toEqual({ accessToken: 'job-token' });
    expect((await rejection(callback({} as never))).message).toBe(OIDC_JOB_EXPIRED_TEXT);
  });

  it('a token refused before its expiry asks for a new sign-in', async () => {
    const callback = callbackOf(Date.now() + 600_000);

    await callback({} as never);
    expect((await rejection(callback({} as never))).message).toBe(OIDC_JOB_REFUSED_TEXT);
  });
});
