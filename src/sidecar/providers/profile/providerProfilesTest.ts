/** The connection test of a profile, saved or not: `test`, and `testSqlite` for a file. */

import type { ConnectionData, SSHConfig } from '@shared/connectionTypes';
import {
  fromMongoProfileInput,
  keptSecrets,
  type MongoProfilePayload,
  type MongoSecretField
} from '@shared/providers/mongodb/mongoProfileInput';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { nextHostKey, withHostKey } from '../../connections/profileHostKey';
import { withOperation } from '../../operations/withOperation';
import { logger, serializeError } from '../../platform/logger';
import { errorCategory, getTelemetry, TelemetryEvents } from '../../telemetry';
import { procedure, requireConnection } from '../../trpc';
import type { ClickhouseTestResponse } from '../clickhouse/client/clickhouseTest';
import { runNetworkTest, testAttemptOf } from '../connectionTestLog';
import { sameEndpoint } from '../mongodb/auth/uriCredentials';
import type { PostgresqlTestResponse } from '../postgresql/client/postgresqlTest';
import type { ProviderRegistry } from '../providerRegistry';
import { ProviderUnavailableError } from '../providerUnavailable';
import type { RedisTestResponse } from '../redis/client/redisTest';
import { redisTestFields } from '../redis/redisTrack';
import { type SqliteTestResponse, testSqlite } from '../sqlite/host/sqliteTest';
import { sqliteTestPath } from '../sqlite/sqliteProfileFile';
import { mongoConnectionSecrets, networkConnectionSecrets } from './connectionSecrets';
import {
  offeredHostKeySchema,
  profileInputSchema,
  sqliteProfileRequestSchema
} from './profileInputSchema';
import {
  KEEPS_ITS_TYPE,
  type ProviderProfilesDeps,
  profileLookups,
  transportOf,
  wordProfileError
} from './providerProfilesShared';
import {
  sameSshEndpoint,
  sameSshRoute,
  splitUriCredential,
  storedSecretMayStay
} from './secretRules';
import { getSessionPassword } from './sessionPasswords';

/** The refusal of a SQLite profile sent to the network engines' test. */
export const SQLITE_TEST_ROUTE = 'A SQLite profile is tested through testSqlite.';

/** A saved test uses only secrets the save would keep, else the password typed this launch. */
function fillKeptSecrets(
  payload: TestPayload,
  stored: ConnectionData,
  kept: readonly MongoSecretField[]
): void {
  const save = {
    savePasswordOff: payload.savePassword === false,
    clearOnAbsent: payload.connectionMode === 'form',
    authMethod: payload.authMethod,
    sameServer:
      sameEndpoint(stored.uri, splitUriCredential(payload).uri) &&
      sameSshRoute(payload.sshConfig, stored.sshConfig)
  };
  // Kept while the URI names its mechanism (rule 3b); `injectUriOptionSecrets` checks the owner.
  if (stored.uriAwsSessionToken && save.sameServer) {
    payload.uriAwsSessionToken = stored.uriAwsSessionToken;
  }
  for (const field of kept) {
    if (field === 'sshPassword') {
      const ssh = payload.sshConfig;
      const password = stored.sshConfig?.password;
      if (
        ssh?.enabled &&
        ssh.authMethod === 'password' &&
        ssh.password === undefined &&
        password &&
        sameSshEndpoint(ssh, stored.sshConfig)
      ) {
        payload.sshConfig = { ...ssh, password };
      }
      continue;
    }
    if (payload[field] !== undefined) continue;
    const value = storedSecretMayStay(field, save) ? stored[field] : undefined;
    const held =
      field === 'password' && storedSecretMayStay(field, { ...save, savePasswordOff: false })
        ? getSessionPassword(stored.id)
        : undefined;
    const used = value || held;
    if (used) payload[field] = used;
  }
}

/** A Test's payload: the input's fields, with the stored secrets the input never carries. */
type TestPayload = MongoProfilePayload & {
  proxyPassword?: string;
  tlsCertificateKeyFilePassword?: string;
  uriAwsSessionToken?: string;
};

export function profileTestProcedures(deps: ProviderProfilesDeps, registry: ProviderRegistry) {
  const { profileService, connectionService, operationsModel } = deps;
  const { grants, savedSqlitePath } = profileLookups(deps, registry);

  /** An engine's name as the registry shows it, such as `Redis`; its ID for an unknown one. */
  const displayNameOf = (providerId: string): string =>
    registry.choices().find((choice) => choice.id === providerId)?.displayName ?? providerId;

  return {
    /** The caller's `operationId`, so Cancel works at once; `saved` fills kept secrets. */
    test: procedure
      .input(
        z.strictObject({
          operationId: z.string().min(1),
          profile: profileInputSchema,
          saved: z.strictObject({ connectionId: z.string().min(1) }).nullable(),
          trustedHostKey: offeredHostKeySchema.optional()
        })
      )
      .mutation(
        async (
          req
        ): Promise<
          PostgresqlTestResponse | ClickhouseTestResponse | RedisTestResponse | undefined
        > => {
          if (req.input.profile.providerId === 'sqlite') {
            // A file's test has its own answer and route.
            throw new TRPCError({ code: 'BAD_REQUEST', message: SQLITE_TEST_ROUTE });
          }
          if (req.input.profile.providerId !== 'mongodb') {
            const input = req.input.profile;
            const savedId = req.input.saved?.connectionId ?? null;
            // A provider the registry does not hold tests no profile.
            if (!registry.has(input.providerId)) {
              throw new ProviderUnavailableError(savedId ?? 'unsaved', input.providerId);
            }
            if (savedId !== null) {
              const providerId = await profileService.providerOf(savedId);
              if (providerId !== undefined && providerId !== input.providerId) {
                throw new TRPCError({ code: 'BAD_REQUEST', message: KEEPS_ITS_TYPE });
              }
            }
            const tested = { provider: input.providerId, ...transportOf(input.config) };
            try {
              // The operation registers before any network or credential work.
              const answer = await withOperation(
                operationsModel,
                {
                  id: req.input.operationId,
                  kind: 'testConnection',
                  title: `Testing connection ${input.name}`
                },
                async (signal) => {
                  const target = await profileService
                    .sqlTestTarget(input, savedId, req.input.trustedHostKey)
                    .catch(wordProfileError);
                  // One `connection.test` row with the test's stages.
                  const attempt = testAttemptOf({
                    operationId: req.input.operationId,
                    providerId: input.providerId,
                    name: input.name,
                    savedId,
                    secrets: networkConnectionSecrets(target)
                  });
                  return deps.attempts.record(attempt, signal, (steps) =>
                    runNetworkTest(input.providerId, target, deps.tunnels, signal, steps)
                  );
                }
              );
              // No host, name or user.
              getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, {
                success: true,
                ...tested,
                ...('serverKind' in answer ? redisTestFields(answer) : {})
              });
              return answer;
            } catch (error) {
              getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, {
                success: false,
                ...tested,
                error_category: errorCategory((error as Error)?.message ?? '')
              });
              logger.warn({ error: serializeError(error) }, 'Connection test failed');
              if (error instanceof TRPCError) throw error;
              // The cause keeps a host-key refusal's code and keys (`surfaceHostKey`).
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message:
                  (error as Error)?.message ||
                  `Failed to connect to ${displayNameOf(input.providerId)}`,
                cause: error
              });
            }
          }
          const payload: TestPayload = fromMongoProfileInput(req.input.profile);
          const stored = req.input.saved
            ? await requireConnection(connectionService, req.input.saved.connectionId)
            : null;
          if (stored?.proxyPassword) payload.proxyPassword = stored.proxyPassword;
          if (stored?.tlsCertificateKeyFilePassword) {
            payload.tlsCertificateKeyFilePassword = stored.tlsCertificateKeyFilePassword;
          }
          if (stored) fillKeptSecrets(payload, stored, keptSecrets(req.input.profile));
          if (payload.sshConfig) {
            const hostKey = nextHostKey(
              payload.sshConfig,
              stored?.sshConfig,
              req.input.trustedHostKey
            );
            payload.sshConfig = withHostKey(payload.sshConfig, hostKey) as SSHConfig;
          }
          try {
            await withOperation(
              operationsModel,
              {
                id: req.input.operationId,
                kind: 'testConnection',
                title: `Testing connection ${payload.name}`
              },
              (signal) =>
                deps.attempts.record(
                  testAttemptOf({
                    operationId: req.input.operationId,
                    providerId: MONGODB_PROVIDER_ID,
                    name: payload.name,
                    savedId: req.input.saved?.connectionId ?? null,
                    secrets: mongoConnectionSecrets(payload)
                  }),
                  signal,
                  (steps) => profileService.test(payload, signal, steps, req.input)
                )
            );
            getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, {
              provider: MONGODB_PROVIDER_ID,
              success: true,
              auth_method: payload.authMethod ?? 'none',
              has_ssh: Boolean(payload.sshConfig?.enabled),
              has_ssl: Boolean(payload.sslConfig?.enabled)
            });
          } catch (error) {
            getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, {
              provider: MONGODB_PROVIDER_ID,
              success: false,
              auth_method: payload.authMethod ?? 'none',
              error_category: errorCategory((error as Error)?.message ?? '')
            });
            logger.warn({ error: serializeError(error) }, 'Connection test failed');
            // The cause keeps a host-key refusal's code and keys (`surfaceHostKey`).
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: (error as Error)?.message || 'Failed to connect to MongoDB',
              cause: error
            });
          }
          // The MongoDB test keeps its void answer.
          return undefined;
        }
      ),

    /** Open the file read-only. A new file's single-use grant is left for the save. */
    testSqlite: procedure
      .input(
        z.strictObject({
          operationId: z.string().min(1),
          profile: sqliteProfileRequestSchema,
          saved: z.strictObject({ connectionId: z.string().min(1) }).nullable()
        })
      )
      .mutation(async (req): Promise<SqliteTestResponse> => {
        const input = req.input.profile;
        const savedId = req.input.saved?.connectionId ?? null;
        if (!registry.has(input.providerId)) {
          throw new ProviderUnavailableError(savedId ?? 'unsaved', input.providerId);
        }
        if (savedId !== null) {
          const providerId = await profileService.providerOf(savedId);
          if (providerId !== undefined && providerId !== input.providerId) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: KEEPS_ITS_TYPE });
          }
        }
        const path = sqliteTestPath(input, grants(), await savedSqlitePath(savedId));
        const tested = { provider: input.providerId, has_ssh: false, has_ssl: false };
        const attempt = { operationId: req.input.operationId, providerId: input.providerId };
        try {
          const answer = await withOperation(
            operationsModel,
            {
              id: req.input.operationId,
              kind: 'testConnection',
              title: `Testing connection ${input.name}`
            },
            async (signal): Promise<SqliteTestResponse> =>
              // A new file opens nothing, so it writes no row; a file's test writes one.
              path === null
                ? { providerId: 'sqlite', newFile: true }
                : deps.attempts.record(
                    testAttemptOf({ ...attempt, name: input.name, savedId, secrets: [path] }),
                    signal,
                    () => testSqlite(path, input.config.queryTimeoutMs, signal)
                  )
          );
          getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, { success: true, ...tested });
          return answer;
        } catch (error) {
          getTelemetry().track(TelemetryEvents.CONNECTION_TESTED, {
            success: false,
            ...tested,
            error_category: errorCategory((error as Error)?.message ?? '')
          });
          logger.warn({ error: serializeError(error) }, 'Connection test failed');
          if (error instanceof TRPCError) throw error;
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: (error as Error)?.message || 'Failed to open the SQLite file',
            cause: error
          });
        }
      })
  };
}
