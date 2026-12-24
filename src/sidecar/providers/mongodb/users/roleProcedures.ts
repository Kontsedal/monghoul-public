/** The routes of a database's roles. */
import z from 'zod';
import { procedure, requireFeatureProfile } from '../../../trpc';
import { runAdminWrite } from '../catalog/adminWrite';
import { authRestrictionSchema, roleRefSchema, run, type UsersDeps } from './usersRequest';
import type { WriteProgress } from './usersService';

const resourceSpecSchema = z.union([
  z.object({ db: z.string(), collection: z.string() }),
  z.object({ cluster: z.literal(true) }),
  z.object({ anyResource: z.literal(true) })
]);

const privilegeSchema = z.object({
  resource: resourceSpecSchema,
  actions: z.array(z.string())
});

export function roleProcedures(deps: UsersDeps) {
  return {
    // ---- Queries ------------------------------------------------------------

    listRoles: procedure
      .input(
        z.object({
          connectionId: z.string(),
          db: z.string().optional(),
          showBuiltin: z.boolean().default(false)
        })
      )
      .query(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('list roles', () =>
          feature.listRoles(connection, req.signal ?? new AbortController().signal, {
            db: req.input.db,
            showBuiltin: req.input.showBuiltin
          })
        );
      }),

    getRole: procedure
      .input(
        z.object({
          connectionId: z.string(),
          role: z.string(),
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
        return run('load the role', () =>
          feature.getRole(connection, req.signal ?? new AbortController().signal, {
            role: req.input.role,
            db: req.input.db,
            showPrivileges: req.input.showPrivileges
          })
        );
      }),

    getRoleMembers: procedure
      .input(z.object({ connectionId: z.string(), role: z.string(), db: z.string() }))
      .query(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('find role members', () =>
          feature.getRoleMembers(connection, req.signal ?? new AbortController().signal, {
            role: req.input.role,
            db: req.input.db
          })
        );
      }),

    // ---- Mutations ----------------------------------------------------------

    createRole: procedure
      .input(
        z.object({
          connectionId: z.string(),
          db: z.string().min(1),
          role: z.string().min(1),
          privileges: z.array(privilegeSchema),
          roles: z.array(roleRefSchema),
          authenticationRestrictions: z.array(authRestrictionSchema).optional()
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('create the role', () =>
          runAdminWrite(
            deps,
            connection,
            `Create role ${req.input.db}.${req.input.role}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `createRole(${req.input.db}.${req.input.role})`
            },
            (context) =>
              feature.createRole(connection, context.signal, {
                db: req.input.db,
                role: req.input.role,
                privileges: req.input.privileges,
                roles: req.input.roles,
                authenticationRestrictions: req.input.authenticationRestrictions
              })
          )
        );
      }),

    setRolePrivileges: procedure
      .input(
        z.object({
          connectionId: z.string(),
          role: z.string(),
          db: z.string(),
          privileges: z.array(privilegeSchema)
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        const progress: WriteProgress = {};
        return run('update the role privileges', () =>
          runAdminWrite(
            deps,
            connection,
            `Set privileges of role ${req.input.db}.${req.input.role}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `setRolePrivileges(${req.input.db}.${req.input.role})`
            },
            (context) =>
              feature.setRolePrivileges(
                connection,
                context.signal,
                {
                  role: req.input.role,
                  db: req.input.db,
                  desiredPrivileges: req.input.privileges
                },
                progress
              ),
            () => progress.writeSent === true
          )
        );
      }),

    setRoleInheritedRoles: procedure
      .input(
        z.object({
          connectionId: z.string(),
          role: z.string(),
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
        return run('update the inherited roles', () =>
          runAdminWrite(
            deps,
            connection,
            `Set inherited roles of role ${req.input.db}.${req.input.role}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `setRoleInheritedRoles(${req.input.db}.${req.input.role})`
            },
            (context) =>
              feature.setRoleInheritedRoles(
                connection,
                context.signal,
                { role: req.input.role, db: req.input.db, desiredRoles: req.input.roles },
                progress
              ),
            () => progress.writeSent === true
          )
        );
      }),

    dropRole: procedure
      .input(z.object({ connectionId: z.string(), role: z.string(), db: z.string() }))
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          deps,
          req.input.connectionId,
          'users'
        );
        return run('drop the role', () =>
          runAdminWrite(
            deps,
            connection,
            `Drop role ${req.input.db}.${req.input.role}`,
            {
              action: 'users',
              source: 'tab',
              database: req.input.db,
              command: `dropRole(${req.input.db}.${req.input.role})`
            },
            (context) =>
              feature.dropRole(connection, context.signal, {
                role: req.input.role,
                db: req.input.db
              })
          )
        );
      })
  };
}
