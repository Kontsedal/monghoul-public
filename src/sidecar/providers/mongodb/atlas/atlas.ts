import type { AtlasConfigState } from '@shared/types';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { AtlasApiConfig } from '../../../connections/connectionsModel';
import { logger } from '../../../platform/logger';
import { getTelemetry, TelemetryEvents } from '../../../telemetry';
import { procedure, requireFeatureProfile, router } from '../../../trpc';
import { ProfileNotFoundError } from '../../providerUnavailable';
import { type FeatureEntryDeps, featureProfile } from '../client/featureEntry';
import { parseUri } from '../client/mongoUri';
import { AtlasApiClient, AtlasApiError, type AtlasCredentials } from './atlasApiClient';
import { findClusterName, resolveProject } from './atlasDiscovery';
import type { AtlasClientFactory } from './atlasProbe';
import { mapAtlasApiError } from './mongoErrors';

/**
 * Feature-agnostic Atlas Administration API router: manages a connection's Atlas
 * credentials and discovers its project and cluster.
 *
 * Credentials are write-only here. `saveCredentials` and `discoverProject` accept keys as input,
 * and nothing returns the private key to the renderer.
 *
 * A credential is an API key pair (HTTP Digest) or a Programmatic Service Account (OAuth2 client
 * credentials). Everything past the input parse works on `AtlasCredentials`, which
 * `atlasApiClient` narrows.
 */

/** What the Atlas routes need. They resolve the `atlas` feature first. */
export interface AtlasDeps extends FeatureEntryDeps {
  atlasClientFactory?: AtlasClientFactory;
}

/**
 * Either credential kind, as tRPC input.
 *
 * A plain `z.union`, not a `z.discriminatedUnion`, and `authType` is optional on the API-key arm,
 * so a caller that sends only `publicKey` and `privateKey` still validates.
 *
 * The arms are told apart by their credential fields, with `authType` as a label. What carries
 * weight is `min(1)` on all four fields: it stops an empty credential from costing a round trip
 * to Atlas.
 */
const credentialsInput = z.union([
  z.object({
    authType: z.literal('api-key').optional(),
    publicKey: z.string().min(1),
    privateKey: z.string().min(1)
  }),
  z.object({
    authType: z.literal('service-account'),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1)
  })
]);

type CredentialsInput = z.infer<typeof credentialsInput>;

function toCredentials(input: CredentialsInput): AtlasCredentials {
  return input.authType === 'service-account'
    ? { authType: 'service-account', clientId: input.clientId, clientSecret: input.clientSecret }
    : { authType: 'api-key', publicKey: input.publicKey, privateKey: input.privateKey };
}

function toStoredConfig(
  input: CredentialsInput,
  projectId: string,
  clusterName: string | undefined,
  secretExpiresAt: string | undefined
): AtlasApiConfig {
  const shared = {
    projectId,
    ...(clusterName != null ? { clusterName } : {})
  };
  return input.authType === 'service-account'
    ? {
        authType: 'service-account',
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        ...shared,
        ...(secretExpiresAt != null ? { secretExpiresAt } : {})
      }
    : {
        authType: 'api-key',
        publicKey: input.publicKey,
        privateKey: input.privateKey,
        ...shared
      };
}

async function runAtlas<T>(action: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AtlasApiError) mapAtlasApiError(err, action);
    throw err;
  }
}

/**
 * The service account's secret expiry, from `GET /groups/{id}/serviceAccounts`, or `undefined`.
 * Never throws: the list needs Project Owner, which such an account usually lacks, and a 403 must
 * not fail a save whose credentials work. Read defensively: an account with several secrets gives
 * the furthest expiry, and anything unparseable gives no date. The shape is from the Admin API
 * docs, not tried against a live account.
 */
async function readSecretExpiry(
  client: AtlasApiClient,
  projectId: string,
  clientId: string
): Promise<string | undefined> {
  interface ServiceAccountRow {
    clientId?: string;
    secrets?: Array<{ expiresAt?: string }>;
  }
  try {
    const accounts = await client.list<ServiceAccountRow>(`/groups/${projectId}/serviceAccounts`);
    const match = accounts.find((a) => a.clientId === clientId);
    const dates = (match?.secrets ?? [])
      .map((secret) => secret.expiresAt)
      .filter((value): value is string => typeof value === 'string')
      .map((value) => ({ value, time: Date.parse(value) }))
      .filter((d) => Number.isFinite(d.time));
    if (dates.length === 0) return undefined;
    return dates.reduce((latest, d) => (d.time > latest.time ? d : latest)).value;
  } catch (err) {
    logger.debug(
      { projectId, error: err instanceof Error ? err.message : String(err) },
      'Could not read the Atlas service-account secret expiry'
    );
    return undefined;
  }
}

export function createAtlasRouter(deps: AtlasDeps) {
  const resolve = (connectionId: string) => requireFeatureProfile(deps, connectionId, 'atlas');
  /**
   * The feature for a read that answers "not configured" for a profile that does not exist;
   * another provider is still refused with its code.
   */
  const resolveOrNone = (connectionId: string) =>
    featureProfile(deps, connectionId, 'atlas').catch((error: unknown) => {
      if (error instanceof ProfileNotFoundError) return undefined;
      throw error;
    });
  const makeClient: AtlasClientFactory =
    deps.atlasClientFactory ?? ((creds) => new AtlasApiClient(creds));

  return router({
    getConfigState: procedure
      .input(z.object({ connectionId: z.string() }))
      .query(async (req): Promise<AtlasConfigState> => {
        const resolved = await resolveOrNone(req.input.connectionId);
        const cfg = await resolved?.feature.get(req.input.connectionId);
        if (!cfg) return { configured: false };
        return {
          configured: true,
          authType: cfg.authType,
          projectId: cfg.projectId,
          clusterName: cfg.clusterName,
          // Only a service account has one. The renderer decides what "soon" means.
          ...(cfg.authType === 'service-account' && cfg.secretExpiresAt != null
            ? { secretExpiresAt: cfg.secretExpiresAt }
            : {})
        };
      }),

    discoverProject: procedure
      .input(z.object({ connectionId: z.string() }).and(credentialsInput))
      .mutation(async (req) => {
        const { connection } = await resolve(req.input.connectionId);
        const { host } = parseUri(connection.uri);
        const client = makeClient(toCredentials(req.input));
        return runAtlas('auto-detect the Atlas project', async () => {
          const match = await resolveProject(client, host);
          return match
            ? {
                found: true,
                projectId: match.projectId,
                projectName: match.projectName,
                clusterName: match.clusterName
              }
            : { found: false };
        });
      }),

    saveCredentials: procedure
      .input(
        z
          .object({ connectionId: z.string(), projectId: z.string().optional() })
          .and(credentialsInput)
      )
      .mutation(async (req): Promise<AtlasConfigState> => {
        const { connection, feature } = await resolve(req.input.connectionId);
        const { host } = parseUri(connection.uri);
        const client = makeClient(toCredentials(req.input));

        const { projectId, clusterName } = await runAtlas(
          'validate the Atlas credentials',
          async () => {
            if (req.input.projectId) {
              // Validates creds/project/IP and best-effort resolves the cluster name.
              const name = await findClusterName(client, req.input.projectId, host);
              return { projectId: req.input.projectId, clusterName: name };
            }
            const match = await resolveProject(client, host);
            if (!match) {
              throw new TRPCError({
                code: 'NOT_FOUND',
                message:
                  'Could not auto-detect the Atlas project for this cluster. Enter the Project ID manually (Atlas → Project Settings).'
              });
            }
            return { projectId: match.projectId, clusterName: match.clusterName };
          }
        );

        // Best-effort, and after the credentials are validated. A service-account secret expires,
        // and knowing the date turns a sudden break into a warning. It needs a scope the account
        // may not have, so a failure here must not fail the save.
        const secretExpiresAt =
          req.input.authType === 'service-account'
            ? await readSecretExpiry(client, projectId, req.input.clientId)
            : undefined;

        const config = toStoredConfig(req.input, projectId, clusterName, secretExpiresAt);
        await feature.set(req.input.connectionId, config);
        // The auth type and whether an expiry was readable. No project id, no cluster name, no
        // key. `has_secret_expiry` has its own field because the response shape is unverified
        // against a live account, and a build that never reads an expiry looks the same as a
        // project the account cannot list.
        getTelemetry().track(TelemetryEvents.ATLAS_LINKED, {
          success: true,
          auth_type: config.authType,
          has_secret_expiry: secretExpiresAt != null
        });
        return {
          configured: true,
          authType: config.authType,
          projectId,
          clusterName,
          ...(secretExpiresAt != null ? { secretExpiresAt } : {})
        };
      }),

    deleteCredentials: procedure
      .input(z.object({ connectionId: z.string() }))
      .mutation(async (req): Promise<AtlasConfigState> => {
        const resolved = await resolveOrNone(req.input.connectionId);
        await resolved?.feature.clear(req.input.connectionId);
        return { configured: false };
      })
  });
}
