/**
 * The providerProfiles tRPC routes. Every write goes through the profile service; inputs are strict
 * (`profileInputSchema.ts`). The connection test is in `providerProfilesTest.ts`.
 */

import {
  clearedSecrets,
  fromMongoProfileInput,
  keptSecrets,
  sessionPasswordOf
} from '@shared/providers/mongodb/mongoProfileInput';
import { MONGODB_PROVIDER_ID, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { isSqlProfileProvider } from '@shared/providers/sql/sqlProfile';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { SIDEBAR_CONNECT_SCOPE, withAttemptScope } from '../../operations/attemptScope';
import { disconnectAttemptOf } from '../../operations/connectionAttempts';
import { broadcastEvent } from '../../platform/eventBus';
import { logger } from '../../platform/logger';
import { getTelemetry, TelemetryEvents } from '../../telemetry';
import { procedure, router } from '../../trpc';
import {
  forgetSessionSecret,
  holdSessionSecret
} from '../postgresql/contract/postgresqlSessionSecrets';
import { providerRegistry } from '../providerRegistry';
import { isRedisAuthenticationFailure } from '../redis/client/redisConnect';
import { isSqlPasswordRefusal } from '../sql/profile/sqlConnect';
import { sqliteSave } from '../sqlite/sqliteProfileFile';
import {
  favoritesChoiceSchema,
  offeredHostKeySchema,
  profileInputSchema
} from './profileInputSchema';
import { isCodecProvider, type ProfileCodecInput } from './providerProfilesModel';
import {
  KEEPS_ITS_TYPE,
  type ProviderProfilesDeps,
  profileLookups,
  transportOf,
  wordProfileError
} from './providerProfilesShared';
import { profileTestProcedures } from './providerProfilesTest';
import { sessionOnly } from './secretsFallback';

type ProfileInput = z.infer<typeof profileInputSchema>;

/** The refusal of `connect` for a profile that is neither a SQL engine's nor Redis's. */
export const SQL_CONNECT_ONLY =
  'Only a SQL or Redis connection connects here. A MongoDB connection connects from its own menu.';

export function createProviderProfilesRouter(deps: ProviderProfilesDeps) {
  const { profileService } = deps;
  const registry = deps.registry ?? providerRegistry;
  const { requireProfile, grants, savedSqlitePath, summaryOf } = profileLookups(deps, registry);

  /**
   * The profile a save writes: as sent, or with its typed password kept for the session where the
   * device has no credential store and the user has not chosen to store passwords.
   */
  async function savedAs(profile: ProfileInput): Promise<ProfileInput> {
    return (await deps.storesPasswords?.()) === false ? sessionOnly(profile) : profile;
  }

  return router({
    /** Every profile, of any provider, as a safe summary. */
    list: procedure.query(() => profileService.list()),

    /** The registered engines in order, for the Database type selector. */
    providers: procedure.query(() => registry.choices()),

    /** Secrets as presence only; an unregistered provider answers its identity. */
    get: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .query((req) => profileService.get(req.input.connectionId).catch(wordProfileError)),

    /** Name and color only: no revision change, so running work goes on. */
    updateDisplay: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          name: z.string().min(1).optional(),
          color: z.string().nullable().optional()
        })
      )
      .mutation(async (req) => {
        const { connectionId, name, color } = req.input;
        await profileService
          .updateDisplay(connectionId, {
            ...(name !== undefined ? { name } : {}),
            ...(color !== undefined ? { color } : {})
          })
          .catch(wordProfileError);
        logger.info({ id: connectionId }, 'Connection display updated');
        return summaryOf(connectionId);
      }),

    /** `trustedHostKey` is stored when it names the profile's SSH server. */
    create: procedure
      .input(
        z.strictObject({
          profile: profileInputSchema,
          trustedHostKey: offeredHostKeySchema.optional()
        })
      )
      .mutation(async (req) => {
        const saved = await savedAs(req.input.profile);
        if (saved.providerId !== 'mongodb') {
          const request = saved;
          // A SQLite file arrives as a grant, redeemed after the name check.
          const save =
            request.providerId === 'sqlite' ? sqliteSave(request, grants(), null) : request;
          const sqlite = 'prepare' in save ? save : null;
          const { id, countBefore } = await profileService
            .createSql(save, { trustedHostKey: req.input.trustedHostKey })
            .catch((error: unknown) => {
              // A write that failed after the save made its file removes the file.
              sqlite?.undo();
              return wordProfileError(error);
            });
          logger.info({ id }, 'Connection added');
          // No host, name or user: the engine and the transport only. A file has neither.
          getTelemetry().track(TelemetryEvents.CONNECTION_CREATED, {
            provider: request.providerId,
            ...(request.providerId === 'sqlite'
              ? { has_ssh: false, has_ssl: false }
              : transportOf(request.config)),
            is_first_ever: countBefore === 0
          });
          return summaryOf(id);
        }
        const payload = fromMongoProfileInput(saved);
        // The name check is the service's, in its critical section.
        const { profile, countBefore } = await profileService
          .create(payload, {
            trustedHostKey: req.input.trustedHostKey,
            sessionPassword: sessionPasswordOf(saved)
          })
          .catch(wordProfileError);
        logger.info({ id: profile.id }, 'Connection added');
        getTelemetry().track(TelemetryEvents.CONNECTION_CREATED, {
          provider: MONGODB_PROVIDER_ID,
          auth_method: payload.authMethod ?? 'none',
          connection_type: payload.connectionType ?? 'direct',
          has_ssh: Boolean(payload.sshConfig?.enabled),
          has_ssl: Boolean(payload.sslConfig?.enabled),
          // The scheme only: no host, no credentials, no database name.
          is_srv: payload.uri.startsWith('mongodb+srv://'),
          is_first_ever: countBefore === 0
        });
        return summaryOf(profile.id);
      }),

    /**
     * A stale revision answers CONFLICT; `trustedHostKey` is a key trusted in this editor session.
     */
    update: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          expectedConfigRevision: z.number().int().positive(),
          profile: profileInputSchema,
          trustedHostKey: offeredHostKeySchema.optional()
        })
      )
      .mutation(async (req) => {
        const saved = await savedAs(req.input.profile);
        const { connectionId, expectedConfigRevision, trustedHostKey } = req.input;
        if (saved.providerId !== 'mongodb') {
          // The database type never changes on an existing connection.
          const providerId = await profileService.providerOf(connectionId);
          if (providerId !== undefined && providerId !== saved.providerId) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: KEEPS_ITS_TYPE });
          }
          const request = saved;
          const save =
            request.providerId === 'sqlite'
              ? sqliteSave(request, grants(), await savedSqlitePath(connectionId))
              : request;
          const sqlite = 'prepare' in save ? save : null;
          const write = await profileService
            .editSql<ProfileCodecInput>(connectionId, save, {
              expectedConfigRevision,
              trustedHostKey
            })
            .catch((error: unknown) => {
              // A write that failed after the save made its file removes the file.
              sqlite?.undo();
              return wordProfileError(error);
            });
          const { before, after } = write.writeProtection;
          if (Boolean(before?.enabled) !== Boolean(after?.enabled)) {
            getTelemetry().track(TelemetryEvents.WRITE_PROTECTION_CONFIGURED, {
              provider: saved.providerId,
              enabled: Boolean(after?.enabled)
            });
          }
          logger.info({ id: connectionId }, 'Connection updated');
          return summaryOf(connectionId);
        }
        const payload = fromMongoProfileInput(saved);
        const { previous } = await profileService
          .edit(
            { ...payload, id: connectionId },
            {
              expectedConfigRevision,
              trustedHostKey,
              keepSecrets: keptSecrets(saved),
              clearSecrets: clearedSecrets(saved),
              sessionPassword: sessionPasswordOf(saved)
            }
          )
          .catch(wordProfileError);
        // A change of write protection, not every save: a rename is not a protection change.
        const before = JSON.stringify(previous.writeProtection ?? null);
        const after = JSON.stringify(payload.writeProtection ?? null);
        if (before !== after) {
          getTelemetry().track(TelemetryEvents.WRITE_PROTECTION_CONFIGURED, {
            provider: MONGODB_PROVIDER_ID,
            enabled: Boolean(payload.writeProtection)
          });
        }
        logger.info({ id: connectionId }, 'Connection updated');
        return summaryOf(connectionId);
      }),

    ...profileTestProcedures(deps, registry),

    /** A key for a server the profile no longer uses answers CONFLICT. */
    trustHostKey: procedure
      .input(z.strictObject({ connectionId: z.string().min(1), hostKey: offeredHostKeySchema }))
      .mutation(async (req) => {
        const { connectionId, hostKey } = req.input;
        await requireProfile(connectionId);
        await profileService.trustHostKey(connectionId, hostKey).catch(wordProfileError);
        logger.info({ id: connectionId, keyType: hostKey.keyType }, 'SSH host key trusted');
      }),

    /** Removes the profile's SSH host key, so the next connect asks again. */
    forgetHostKey: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .mutation(async (req) => {
        await requireProfile(req.input.connectionId);
        await profileService.forgetHostKey(req.input.connectionId).catch(wordProfileError);
        logger.info({ id: req.input.connectionId }, 'SSH host key forgotten');
      }),

    /** Close clients and tunnels and forget the typed password, so a reconnect can fix a typo. */
    disconnect: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .mutation(async (req) => {
        const { connectionId } = req.input;
        const providerId = await requireProfile(connectionId);
        // The user's Disconnect is one `connection.disconnect` row on every engine.
        const summary = (await profileService.list()).find((row) => row.id === connectionId);
        const row = deps.attempts.begin(
          disconnectAttemptOf({
            providerId,
            connectionId,
            label: summary?.name ?? connectionId,
            configRevision: summary?.configRevision ?? 0
          })
        );
        try {
          await profileService.disconnect(connectionId);
        } catch (error) {
          await row.fail(error);
          throw error;
        }
        await row.succeed();
        broadcastEvent({
          type: 'connectionStatus:changed',
          payload: { connectionId: req.input.connectionId, status: 'offline' }
        });
        // The forgotten session password can make the summary `credentials-required`.
        broadcastEvent({ type: 'providerProfiles:invalidate' });
      }),

    /**
     * `PASSWORD_REQUIRED` and an untrusted host key reach the client; a refused typed password is
     * forgotten.
     */
    connect: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .mutation(async (req) => {
        const { connectionId } = req.input;
        const providerId = await requireProfile(connectionId);
        // A closed window stops the open.
        const signal = req.signal ?? new AbortController().signal;
        const open =
          providerId === REDIS_PROVIDER_ID
            ? deps.connectRedis && (() => deps.connectRedis?.(connectionId, signal))
            : isSqlProfileProvider(providerId) &&
              deps.connectSql &&
              (() => deps.connectSql?.(providerId, connectionId, signal));
        if (!open) throw new TRPCError({ code: 'BAD_REQUEST', message: SQL_CONNECT_ONLY });
        try {
          // The user's Connect: an open is the user's row from the sidebar.
          await withAttemptScope(SIDEBAR_CONNECT_SCOPE, open);
        } catch (error) {
          if (isSqlPasswordRefusal(error) || isRedisAuthenticationFailure(error)) {
            forgetSessionSecret(connectionId, 'database');
            // The summary can be `credentials-required` again.
            broadcastEvent({ type: 'providerProfiles:invalidate' });
          }
          if (error instanceof TRPCError) throw error;
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: (error as Error)?.message || 'Failed to connect',
            cause: error
          });
        }
      }),

    /** Held in memory, for the revision the prompt showed; another revision answers CONFLICT. */
    setSessionPassword: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          configRevision: z.number().int().min(1),
          password: z.string().min(1)
        })
      )
      .mutation(async (req) => {
        const { connectionId, configRevision, password } = req.input;
        await requireProfile(connectionId);
        const summary = await summaryOf(connectionId);
        // A ClickHouse profile takes one too, and a Redis one.
        if (!isCodecProvider(summary.providerId)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Only a SQL or Redis connection takes a session password here'
          });
        }
        if (summary.configRevision !== configRevision) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'The connection changed since the password prompt opened'
          });
        }
        holdSessionSecret(connectionId, configRevision, 'database', password);
        // The summary was `credentials-required` and is `available` now.
        broadcastEvent({ type: 'providerProfiles:invalidate' });
      }),

    /** Deletes a profile with the user's favorites choice. */
    delete: procedure
      .input(z.strictObject({ connectionId: z.string().min(1), favorites: favoritesChoiceSchema }))
      .mutation(async (req) => {
        const { connectionId, favorites } = req.input;
        const provider = await requireProfile(connectionId);
        const deleted = await profileService
          .delete(connectionId, favorites)
          .catch(wordProfileError);
        logger.info({ id: connectionId, ...deleted }, 'Connection deleted');
        getTelemetry().track(TelemetryEvents.CONNECTION_DELETED, { provider });
        return deleted;
      })
  });
}
