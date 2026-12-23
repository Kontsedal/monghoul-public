import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { GrantRedeemer } from '../dataTransfer/grantedPaths';
import { SIDEBAR_CONNECT_SCOPE, withAttemptScope } from '../operations/attemptScope';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { broadcastEvent } from '../platform/eventBus';
import type { ProviderCatalogService } from '../providers/catalog/providerCatalogService';
import type { OidcSignIns } from '../providers/mongodb/auth/oidc/oidcSignIns';
import { createCollectionAdminProcedures } from '../providers/mongodb/catalog/collectionAdmin';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../providers/mongodb/catalog/mongoCatalogModel';
import {
  CONNECTION_CANCELLED,
  type ConnectionPool
} from '../providers/mongodb/client/connectionPool';
import type { MongoFeatures } from '../providers/mongodb/mongodbFeatures';
import { schemaCurationEditSchema } from '../providers/mongodb/schema/schemaCurationRepository';
import type { SchemaService } from '../providers/mongodb/schema/schemaService';
import type { ProviderProfilesService } from '../providers/profile/providerProfilesService';
import {
  hasSessionPassword,
  isAuthenticationFailure,
  PASSWORD_REQUIRED,
  PasswordRequiredError
} from '../providers/profile/sessionPasswords';
import { procedure, requireConnection, router } from '../trpc';
import { createDatabaseTransferProcedures } from './databaseTransfer';
import { createIndexProcedures } from './indexProcedures';
import { createSchemaStatsProcedures } from './schemaStatsProcedures';
import { createValidationProcedures } from './validationProcedures';

export interface ConnectionTreeDeps {
  connectionService: ConnectionService;
  catalogService: ProviderCatalogService;
  schemaService: SchemaService;
  /** The MongoDB features and the provider lookup the feature entries resolve through. */
  features: MongoFeatures;
  providerOf(connectionId: string): Promise<string | undefined>;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /**
   * The SQL profiles with an open generation, PostgreSQL's and ClickHouse's, which read as
   * online; none for a test that builds no runtime.
   */
  sqlOpenIds?: () => string[];
  /** A written collection: a duplication's targets turn stale. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
  /** The dialog grants the routes redeem for a path. */
  dialogGrants: GrantRedeemer;
  /** The runtime's query pool: the status and connect routes read it. */
  connectionPool: Pick<ConnectionPool, 'has' | 'getOrCreate'>;
  /** The owner of the session passwords: connect holds and forgets one through it. */
  sessionPasswords: Pick<
    ProviderProfilesService,
    'holdSessionPasswordAt' | 'forgetSessionPassword'
  >;
  /** The MONGODB-OIDC token store, and the disconnect a sign-out runs after it forgets. */
  oidc: {
    signIns: Pick<OidcSignIns, 'cancel' | 'signOut'>;
    disconnect(connectionId: string): Promise<void>;
  };
}

/** The answer to a password typed for a profile that changed while the prompt was open. */
export const PROFILE_CHANGED_TEXT =
  'The connection changed while the password was asked for. Connect again.';

export function createConnectionTreeRouter(deps: ConnectionTreeDeps) {
  const {
    connectionService,
    catalogService,
    schemaService,
    features,
    providerOf,
    operationsModel,
    operationLogsModel,
    connectionPool: pool,
    sessionPasswords
  } = deps;

  return router({
    // The profiles are read through `providerProfiles.list` and `providerProfiles.get`.

    getIndexes: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string(), collectionName: z.string() }))
      .query(async (req) => {
        await requireConnection(connectionService, req.input.connectionId);
        return connectionService.getIndexes(
          req.input.connectionId,
          req.input.dbName,
          req.input.collectionName
        );
      }),

    ...createCollectionAdminProcedures({
      features,
      providerOf,
      connectionService,
      catalogService,
      operationsModel,
      operationLogsModel
    }),

    ...createDatabaseTransferProcedures({
      connectionService,
      operationsModel,
      operationLogsModel,
      features,
      providerOf,
      dialogGrants: deps.dialogGrants,
      ...(deps.catalog ? { catalog: deps.catalog } : {})
    }),

    ...createIndexProcedures({
      features,
      providerOf,
      connectionService,
      catalogService,
      operationsModel,
      operationLogsModel
    }),

    ...createSchemaStatsProcedures({
      features,
      providerOf,
      connectionService,
      operationsModel
    }),

    getDbSchemas: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string() }))
      .query((req) => schemaService.getDbSchemas(req.input.connectionId, req.input.dbName)),

    // The user's decisions about a collection's schema (`schemaCuration.ts`). They are edits,
    // not a whole schema from the renderer, so the modal's copy cannot overwrite whatever an
    // analysis stored meanwhile.
    getSchemaCuration: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string(), collectionName: z.string() }))
      .query((req) => schemaService.curation(req.input)),

    editSchemaCuration: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          edit: schemaCurationEditSchema
        })
      )
      .mutation(async (req) => {
        const { edit, ...ref } = req.input;
        const result = await schemaService.editCuration(ref, edit);
        broadcastEvent({ type: 'connectionTree:invalidate' });
        return result;
      }),

    ...createValidationProcedures({
      features,
      providerOf,
      connectionService,
      operationsModel,
      operationLogsModel
    }),

    getConnectionStatuses: procedure.query(async () => {
      const connections = await connectionService.list();
      const statuses: Record<string, 'online' | 'offline'> = {};
      for (const conn of connections) {
        statuses[conn.id] = pool.has(conn.id) ? 'online' : 'offline';
      }
      for (const id of deps.sqlOpenIds?.() ?? []) statuses[id] = 'online';
      return statuses;
    }),

    /**
     * `password` is for connections saved with `savePassword: false`, whose stored URI carries a
     * username and no credential. It is held in the sidecar's process memory for the session and
     * never written anywhere — see `providers/profile/sessionPasswords.ts`.
     *
     * The renderer does not have to know in advance whether one is needed: connecting without it
     * fails with `UNAUTHORIZED` and `PASSWORD_REQUIRED`, which is the signal to prompt and retry.
     * That keeps the "does this need a password?" question in the one place that can answer it
     * structurally, instead of duplicating the rule into a projection the UI reads.
     */
    connect: procedure
      .input(
        z
          .object({
            connectionId: z.string(),
            password: z.string().optional(),
            /**
             * The profile revision the password prompt showed. A
             * password comes with one: an edit between the prompt and the answer can repoint the
             * profile, and the password typed for the old server must not reach the new one.
             */
            configRevision: z.number().int().positive().optional()
          })
          .refine((input) => input.password === undefined || input.configRevision !== undefined, {
            message: 'A password needs the configRevision its prompt showed'
          })
      )
      .mutation(async (req) => {
        const connection = await connectionService.getById(req.input.connectionId);
        if (!connection) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Connection not found' });
        }
        if (req.input.password !== undefined) {
          const held = await sessionPasswords.holdSessionPasswordAt(
            req.input.connectionId,
            req.input.password,
            req.input.configRevision as number
          );
          if (!held) {
            throw new TRPCError({ code: 'CONFLICT', message: PROFILE_CHANGED_TEXT });
          }
        }
        try {
          // The user's Connect: an open is the user's row from the sidebar.
          await withAttemptScope(SIDEBAR_CONNECT_SCOPE, () => pool.getOrCreate(connection));
        } catch (error) {
          // Cancelling the `connect:<id>` operation row aborts the attempt. That is a user action,
          // not a connection failure — surface it as such instead of as an opaque 500.
          if (error instanceof Error && error.message === CONNECTION_CANCELLED) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: CONNECTION_CANCELLED });
          }
          // No password is held and one is needed — first attempt on a connection saved with
          // "Save password" off. Nothing to clear: `applySessionPassword` only raises this when
          // the map has no entry for the id.
          if (error instanceof PasswordRequiredError) {
            throw new TRPCError({ code: 'UNAUTHORIZED', message: PASSWORD_REQUIRED });
          }
          // A password IS held and the server rejected it. Answered the same way as a missing one,
          // because the user's next move is the same: type it again. The held value goes first —
          // leaving it would make every later operation on this connection fail identically, and
          // the only cure would be disconnecting a connection that never connected.
          if (hasSessionPassword(req.input.connectionId) && isAuthenticationFailure(error)) {
            sessionPasswords.forgetSessionPassword(req.input.connectionId);
            throw new TRPCError({ code: 'UNAUTHORIZED', message: PASSWORD_REQUIRED });
          }
          throw error;
        }
        broadcastEvent({
          type: 'connectionStatus:changed',
          payload: { connectionId: req.input.connectionId, status: 'online' }
        });
      }),

    /**
     * Stops the sign-in that `oidcSignIn:started` named. The connect or test that waits for it
     * fails with "The sign-in was cancelled.", and `oidcSignIn:ended` says `cancelled`. Answers
     * false when the sign-in has ended already.
     */
    cancelOidcSignIn: procedure
      .input(z.strictObject({ signInId: z.string().min(1) }))
      .mutation((req) => deps.oidc.signIns.cancel(req.input.signInId)),

    /**
     * Signs the connection out: the sidecar forgets its OIDC tokens, the stored one included, and
     * stops a running sign-in, then closes the profile's clients, so no open client keeps using
     * the old token. The next connect asks the person to sign in again.
     */
    oidcSignOut: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .mutation(async (req) => {
        const { connectionId } = req.input;
        // The stored sign-in is gone before the answer, so a restart right after asks again.
        await deps.oidc.signIns.signOut(connectionId);
        await deps.oidc.disconnect(connectionId);
        broadcastEvent({
          type: 'connectionStatus:changed',
          payload: { connectionId, status: 'offline' }
        });
      })
  });
}
