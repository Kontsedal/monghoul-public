/** The routes of a database's users, and of what the connection may manage. */
import z from 'zod';
import { procedure, requireFeatureProfile } from '../../../trpc';
import { runAdminWrite } from '../catalog/adminWrite';
import { authRestrictionSchema, roleRefSchema, run, type UsersDeps } from './usersRequest';
import type { WriteProgress } from './usersService';

const mechanismSchema = z.enum(['SCRAM-SHA-1', 'SCRAM-SHA-256']);

// Optional Atlas-managed extras. Ignored by the self-hosted path; only meaningful
// when the connection is atlas-managed (consumed by AtlasUserProvider).
const atlasScopeSchema = z.object({
  name: z.string(),
  type: z.enum(['CLUSTER', 'DATA_LAKE', 'STREAM'])
});
const atlasLabelSchema = z.object({ key: z.string(), value: z.string() });
const atlasUserExtras = {
  scopes: z.array(atlasScopeSchema).optional(),
  deleteAfterDate: z.string().optional(),
  description: z.string().optional(),
  labels: z.array(atlasLabelSchema).optional(),
  x509Type: z.enum(['NONE', 'CUSTOMER', 'MANAGED']).optional(),
  awsIAMType: z.enum(['NONE', 'USER', 'ROLE']).optional(),
  oidcAuthType: z.enum(['NONE', 'USER', 'IDP_GROUP']).optional(),
  ldapAuthType: z.enum(['NONE', 'USER', 'GROUP']).optional()
};
const atlasProfileExtras = {
  scopes: z.array(atlasScopeSchema).optional(),
  description: z.string().optional(),
  labels: z.array(atlasLabelSchema).optional(),
  deleteAfterDate: z.string().optional()
};

export function userProcedures(deps: UsersDeps) {
  return {
    // ---- Queries ------------------------------------------------------------

    getCapability: procedure.input(z.object({ connectionId: z.string() })).query(async (req) => {
      const { connection, feature } = await requireFeatureProfile(
        deps,
        req.input.connectionId,
        'users'
      );
      return run('check user-management capabilities', () =>
        feature.probeCapability(connection, req.signal ?? new AbortController().signal)
      );
    }),

    listUsers: procedure
      .input(
        z.object({
          connectionId: z.string(),
          db: z.string().optional(),
          forAllDBs: z.boolean().default(false)
        })
      )
      .query(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('list users', () =>
          feature.listUsers(connection, req.signal ?? new AbortController().signal, {
            db: req.input.db,
            forAllDBs: req.input.forAllDBs
          })
        );
      }),

    getUser: procedure
      .input(
        z.object({
          connectionId: z.string(),
          user: z.string(),
          db: z.string(),
          showPrivileges: z.boolean().default(true)
        })
      )
      .query(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('load the user', () =>
          feature.getUser(connection, req.signal ?? new AbortController().signal, {
            user: req.input.user,
            db: req.input.db,
            showPrivileges: req.input.showPrivileges
          })
        );
      }),

    // ---- Mutations ----------------------------------------------------------

    createUser: procedure
      .input(
        z
          .object({
            connectionId: z.string(),
            db: z.string().min(1),
            username: z.string().min(1),
            password: z.string().optional(),
            customData: z.record(z.string(), z.any()).optional(),
            roles: z.array(roleRefSchema),
            authenticationRestrictions: z.array(authRestrictionSchema).optional(),
            mechanisms: z.array(mechanismSchema).optional(),
            ...atlasUserExtras
          })
          .refine(
            (v) =>
              v.db === '$external' ||
              (v.password != null && v.password.length > 0) ||
              (v.oidcAuthType != null && v.oidcAuthType !== 'NONE'),
            {
              message:
                'A password is required unless the user is created on the $external database.',
              path: ['password']
            }
          )
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('create the user', () =>
          runAdminWrite(
            deps,
            connection,
            `Create user ${req.input.db}.${req.input.username}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `createUser(${req.input.db}.${req.input.username})`
            },
            (context) =>
              feature.createUser(connection, context.signal, {
                db: req.input.db,
                username: req.input.username,
                password: req.input.password,
                customData: req.input.customData,
                roles: req.input.roles,
                authenticationRestrictions: req.input.authenticationRestrictions,
                mechanisms: req.input.mechanisms,
                scopes: req.input.scopes,
                deleteAfterDate: req.input.deleteAfterDate,
                description: req.input.description,
                labels: req.input.labels,
                x509Type: req.input.x509Type,
                awsIAMType: req.input.awsIAMType,
                oidcAuthType: req.input.oidcAuthType,
                ldapAuthType: req.input.ldapAuthType
              })
          )
        );
      }),

    updateUserProfile: procedure
      .input(
        z.object({
          connectionId: z.string(),
          user: z.string(),
          db: z.string(),
          customData: z.record(z.string(), z.any()).optional(),
          mechanisms: z.array(mechanismSchema).optional(),
          ...atlasProfileExtras
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('update the user', () =>
          runAdminWrite(
            deps,
            connection,
            `Update user ${req.input.db}.${req.input.user}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `updateUser(${req.input.db}.${req.input.user})`
            },
            (context) =>
              feature.updateUserProfile(connection, context.signal, {
                user: req.input.user,
                db: req.input.db,
                customData: req.input.customData,
                mechanisms: req.input.mechanisms,
                scopes: req.input.scopes,
                description: req.input.description,
                labels: req.input.labels,
                deleteAfterDate: req.input.deleteAfterDate
              })
          )
        );
      }),

    changePassword: procedure
      .input(
        z.object({
          connectionId: z.string(),
          user: z.string(),
          db: z.string(),
          password: z.string().min(1)
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('change the password', () =>
          runAdminWrite(
            deps,
            connection,
            `Set password of user ${req.input.db}.${req.input.user}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `changePassword(${req.input.db}.${req.input.user})`
            },
            (context) =>
              feature.changePassword(connection, context.signal, {
                user: req.input.user,
                db: req.input.db,
                password: req.input.password
              })
          )
        );
      }),

    dropUser: procedure
      .input(
        z.object({
          connectionId: z.string(),
          user: z.string(),
          db: z.string(),
          confirmLastUserAdmin: z.boolean().default(false)
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('drop the user', () =>
          runAdminWrite(
            deps,
            connection,
            `Drop user ${req.input.db}.${req.input.user}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `dropUser(${req.input.db}.${req.input.user})`
            },
            (context) =>
              feature.dropUser(connection, context.signal, {
                user: req.input.user,
                db: req.input.db,
                confirmLastUserAdmin: req.input.confirmLastUserAdmin
              })
          )
        );
      }),

    setUserRoles: procedure
      .input(
        z.object({
          connectionId: z.string(),
          user: z.string(),
          db: z.string(),
          roles: z.array(roleRefSchema)
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        const progress: WriteProgress = {};
        return run('update the user roles', () =>
          runAdminWrite(
            deps,
            connection,
            `Set roles of user ${req.input.db}.${req.input.user}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `setUserRoles(${req.input.db}.${req.input.user})`
            },
            (context) =>
              feature.setUserRoles(
                connection,
                context.signal,
                { user: req.input.user, db: req.input.db, desiredRoles: req.input.roles },
                progress
              ),
            () => progress.writeSent === true
          )
        );
      })
  };
}
