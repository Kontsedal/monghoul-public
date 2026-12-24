/**
 * The Create User, Edit User and Change Password modal. Outside React, `ctx.deps` supplies toasts,
 * modals and invalidation, so the whole submit (mutate, invalidate, toast, close) lives here;
 * `modalId` is a prop for the same reason. The text fields are a `createForm` with no validators,
 * because the view shows no per-field error; submit is gated by the mode-dependent `canSubmit`.
 */

import {
  computed,
  createField,
  createForm,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import {
  rolesQuery,
  userCapabilityQuery,
  userQuery,
  usersListQuery
} from '@renderer/data/queries/connections/users';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { AtlasUserScope, RoleRef } from '@shared/types';
import { createUserCommand } from '../shellCommand';
import type { UserModalProps } from './userModal.types';

const PW_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const roleKey = (r: RoleRef) => `${r.role} ${r.db}`;

export const userModalController = defineController((ctx, props: UserModalProps) => {
  const { connectionId, mode, user, modalId } = props;

  // `createField<string>(ctx, '')` — the explicit annotation matters: `createField(ctx, '')` infers `Field<''>`
  // through literal narrowing.
  const form = createForm(ctx, {
    username: createField<string>(ctx, user?.user ?? ''),
    authDb: createField<string>(ctx, user?.db ?? 'admin'),
    password: createField<string>(ctx, ''),
    description: createField<string>(ctx, user?.description ?? ''),
    deleteAfterDate: createField<string>(
      ctx,
      user?.deleteAfterDate ? user.deleteAfterDate.slice(0, 10) : ''
    )
  });
  const f = form.fields;

  // Presentation toggle, not a form value.
  const revealPassword = signal(false);
  const roles = signal<RoleRef[]>(user?.roles ?? []);

  /**
   * Atlas user SCOPES — which clusters and data lakes the user may reach.
   *
   * A signal rather than a `createField`, for the same reason `roles` is: the form's fields are
   * strings bound to inputs, and this is a list the user edits by adding and removing rows.
   *
   * **Empty means every cluster in the project**, which is Atlas's own default and why there is no
   * "all" row to add — the absence IS the value. That also means an edit cannot distinguish "the
   * user had no scopes" from "the user's scopes were cleared", and it does not need to: both send
   * an empty array, and Atlas reads both the same way.
   */
  const scopes = signal<AtlasUserScope[]>(user?.scopes ?? []);

  // Atlas-managed connections expose extra user fields (temporary users, etc.).
  const capability = createQuery(ctx, userCapabilityQuery, () => [connectionId]);
  const isAtlas = computed(() => capability.data.value?.mode === 'atlas-managed');

  const wantsRoles = mode !== 'password';
  const availableRoles = createQuery(ctx, rolesQuery, {
    key: () => [connectionId, true] as [string, boolean],
    enabled: () => wantsRoles
  });

  const hasSpecialChars = computed(() => /[:/?#[\]@]/.test(f.password.value));

  /**
   * The `mongosh` equivalent of what Create is about to do, live off the form.
   *
   * `null` outside create mode and on an `atlas-managed` connection: the other modes are
   * `changePassword` / `setUserRoles` rather than `createUser`, and Atlas creates users
   * through its Admin API, where two of this form's fields (description, auto-expiry)
   * have no shell equivalent at all — a command that silently dropped them would be a
   * plausible-looking lie. The password is `passwordPrompt()`, never the typed one; see
   * `features/modals/users/shellCommand.ts`.
   */
  const shellCommand = computed<string | null>(() => {
    if (mode !== 'create' || isAtlas.value) return null;
    const username = f.username.value.trim();
    if (!username) return null;
    return createUserCommand({
      db: f.authDb.value,
      username,
      hasPassword: f.authDb.value !== '$external' && f.password.value.length > 0,
      roles: roles.value
    });
  });

  async function copyShellCommand(): Promise<void> {
    const command = shellCommand.peek();
    if (!command) return;
    try {
      await ctx.deps.clipboard.writeText(command);
      ctx.deps.toast.success('Command copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  const canSubmit = computed(() => {
    if (mode === 'create') {
      return (
        f.username.value.trim().length > 0 &&
        (f.authDb.value === '$external' || f.password.value.length > 0)
      );
    }
    if (mode === 'password') return f.password.value.length > 0;
    return true; // edit
  });

  const roleDiff = computed(() => {
    if (mode !== 'edit' || !user) return { added: [] as RoleRef[], removed: [] as RoleRef[] };
    const cur = new Set(user.roles.map(roleKey));
    const next = new Set(roles.value.map(roleKey));
    return {
      added: roles.value.filter((r) => !cur.has(roleKey(r))),
      removed: user.roles.filter((r) => !next.has(roleKey(r)))
    };
  });

  const users = ctx.deps.trpc.users;
  const createUser = trpcMutation(ctx, users.createUser, {
    name: 'users.createUser',
    errorFallback: 'Failed to create user'
  });
  const changePassword = trpcMutation(ctx, users.changePassword, {
    name: 'users.changePassword',
    errorFallback: 'Failed to change password'
  });
  const setUserRoles = trpcMutation(ctx, users.setUserRoles, {
    name: 'users.setUserRoles',
    errorFallback: 'Failed to update roles'
  });
  const updateProfile = trpcMutation(ctx, users.updateUserProfile, {
    name: 'users.updateUserProfile',
    errorFallback: 'Failed to update user'
  });

  const isPending = computed(
    () =>
      createUser.isPending.value ||
      setUserRoles.isPending.value ||
      changePassword.isPending.value ||
      updateProfile.isPending.value
  );

  function generatePassword(): void {
    const bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    let pw = '';
    for (const b of bytes) pw += PW_CHARSET.charAt(b % PW_CHARSET.length);
    f.password.set(pw);
    revealPassword.set(true);
  }

  function addScope(): void {
    scopes.set([...scopes.value, { name: '', type: 'CLUSTER' }]);
  }
  function removeScope(index: number): void {
    scopes.set(scopes.value.filter((_, i) => i !== index));
  }
  function setScope(index: number, next: AtlasUserScope): void {
    scopes.set(scopes.value.map((s, i) => (i === index ? next : s)));
  }

  async function submit(): Promise<void> {
    const username = f.username.value;
    const authDb = f.authDb.value;
    const password = f.password.value;
    const description = f.description.value;
    const deleteAfterDate = f.deleteAfterDate.value;
    const atlas = isAtlas.value;
    // A row the user added and left blank is not a scope. Trimmed here rather than blocking
    // submit on it: an empty row is an unfinished thought, not an error to report.
    const namedScopes = scopes.value
      .map((s) => ({ ...s, name: s.name.trim() }))
      .filter((s) => s.name.length > 0);

    try {
      if (mode === 'create') {
        await createUser.run({
          connectionId,
          db: authDb,
          username: username.trim(),
          password: password.length > 0 ? password : undefined,
          roles: roles.value,
          description: atlas && description ? description : undefined,
          deleteAfterDate:
            atlas && deleteAfterDate ? new Date(deleteAfterDate).toISOString() : undefined,
          scopes: atlas && namedScopes.length > 0 ? namedScopes : undefined
        });
        ctx.deps.toast.success(`User "${authDb}.${username.trim()}" created`);
      } else if (mode === 'password') {
        await changePassword.run({ connectionId, user: username, db: authDb, password });
        ctx.deps.toast.success('Password changed');
      } else {
        await setUserRoles.run({ connectionId, user: username, db: authDb, roles: roles.value });
        if (atlas) {
          await updateProfile.run({
            connectionId,
            user: username,
            db: authDb,
            description: description || undefined,
            deleteAfterDate: deleteAfterDate ? new Date(deleteAfterDate).toISOString() : undefined,
            // Always sent on the edit path, INCLUDING when empty: an empty array is how a user's
            // scopes are cleared back to "every cluster in the project", and `undefined` would
            // mean "leave them alone" instead.
            scopes: namedScopes
          });
        }
        if (password.length > 0) {
          await changePassword.run({ connectionId, user: username, db: authDb, password });
        }
        ctx.deps.toast.success(`User "${authDb}.${username}" updated`);
      }
      // Both halves are needed: `listUsers` AND `getUser`, because a self-only connection reads
      // the user it just edited through the latter. `invalidateAll()` rather than per-key, since
      // the write can change any of them.
      //
      // The `await` is load-bearing: `invalidate()` resolves after the refetch it triggered
      // settles, so the modal stays open across the refresh.
      await bindFor(ctx.deps.trpc, usersListQuery).invalidateAll();
      await bindFor(ctx.deps.trpc, userQuery).invalidateAll();
      ctx.deps.modals.close(modalId);
    } catch {
      // Errors already surfaced by each mutation's onError toast.
    }
  }

  return {
    mode,
    connectionName: props.connectionName,
    modalId,
    form,
    revealPassword,
    roles,
    capability,
    availableRoles,
    isAtlas,
    atlasClusterName: computed(() => capability.data.value?.atlasClusterName),
    scopes,
    addScope,
    removeScope,
    setScope,
    wantsRoles,
    hasSpecialChars,
    shellCommand,
    copyShellCommand,
    canSubmit,
    roleDiff,
    isPending,
    generatePassword,
    submit,
    closeModal: (id: string) => ctx.deps.modals.close(id)
  };
});
