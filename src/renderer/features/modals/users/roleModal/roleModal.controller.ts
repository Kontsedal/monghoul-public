/**
 * The Create and Edit Role modal. The server seed is a one-shot `firstFreshValue()` promise, not an
 * effect: an effect on `[mode, roleQuery.data]` re-runs on every new data identity, so a refetch
 * mid-edit would discard unsaved privilege rows. (Nothing invalidates `users.getRole` while the
 * modal is open anyway.)
 */

import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import {
  roleQuery,
  rolesQuery,
  userCapabilityQuery,
  usersListQuery
} from '@renderer/data/queries/connections/users';
import { firstFreshValue } from '@renderer/data/queries/firstFreshValue';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { MongoPrivilege, ResourceSpec, RoleRef } from '@shared/types';
import { createRoleCommand } from '../shellCommand';
import type { PrivRow, RoleModalProps } from './roleModal.types';

export const roleModalController = defineController((ctx, props: RoleModalProps) => {
  const { connectionId, mode, modalId } = props;

  const roleName = signal(props.role?.role ?? '');
  const db = signal(props.role?.db ?? 'admin');
  const privRows = signal<PrivRow[]>([]);
  const inheritedRoles = signal<RoleRef[]>([]);

  const isEdit = mode === 'edit' && !!props.role;

  const role = createQuery(ctx, roleQuery, {
    key: () =>
      [connectionId, props.role?.role ?? '', props.role?.db ?? ''] as [string, string, string],
    enabled: () => isEdit
  });

  /**
   * Atlas custom roles can only grant the Atlas action subset, and cannot grant `anyResource` at
   * all — an invalid pick otherwise reaches the API and comes back as a mapped 400, which reads as
   * "the app is broken" rather than "that action does not exist here".
   *
   * The capability query is already warm whenever this modal is reachable: the User Management tab
   * subscribes to it to decide whether roles can be managed at all, and it is the same
   * per-connection cache entry with a 30s `staleTime`. So this costs no extra round trip.
   */
  const capability = createQuery(ctx, userCapabilityQuery, { key: () => [connectionId] });
  const isAtlasManaged = computed(() => capability.data.value?.mode === 'atlas-managed');

  // One-shot seed. Guarded because the seed can resolve after the modal was closed, and
  // writing into a disposed controller's signals is pointless.
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
  });
  if (isEdit) {
    firstFreshValue(role)
      .then((data) => {
        if (disposed || !data) return;
        privRows.set(
          (data.privileges ?? []).map((p) => ({
            id: crypto.randomUUID(),
            resource: p.resource,
            actions: p.actions
          }))
        );
        inheritedRoles.set(data.roles ?? []);
      })
      .catch(() => {
        // Load failures already surface through the query's error state; the form stays empty.
      });
  }

  // Options for the inherited-roles picker. Same query the user modal uses, so opening both in a
  // session shares one fetch and one cache entry.
  const availableRoles = createQuery(
    ctx,
    rolesQuery,
    () => [connectionId, true] as [string, boolean]
  );

  const users = ctx.deps.trpc.users;
  const createRole = trpcMutation(ctx, users.createRole, {
    name: 'users.createRole',
    errorFallback: 'Failed to create role'
  });
  const setRolePrivileges = trpcMutation(ctx, users.setRolePrivileges, {
    name: 'users.setRolePrivileges',
    errorFallback: 'Failed to update privileges'
  });
  const setRoleInheritedRoles = trpcMutation(ctx, users.setRoleInheritedRoles, {
    name: 'users.setRoleInheritedRoles',
    errorFallback: 'Failed to update inherited roles'
  });

  const isPending = computed(
    () =>
      createRole.isPending.value ||
      setRolePrivileges.isPending.value ||
      setRoleInheritedRoles.isPending.value ||
      (mode === 'edit' && role.isLoading.value)
  );

  const privileges = computed<MongoPrivilege[]>(() =>
    privRows.value
      .filter((r) => r.actions.length > 0)
      .map((r) => ({ resource: r.resource, actions: r.actions }))
  );

  /**
   * The `mongosh` equivalent of what Create will do, live from the form; rows with no actions are
   * left out, as `submit` does. `null` in edit mode (editing is `updateRole`, a different command)
   * and on an `atlas-managed` connection, where Atlas refuses `db.createRole(...)` and the command
   * would be a plausible-looking lie.
   */
  const shellCommand = computed<string | null>(() => {
    if (mode !== 'create' || isAtlasManaged.value) return null;
    const name = roleName.value.trim();
    if (!name) return null;
    return createRoleCommand({
      db: db.value.trim(),
      role: name,
      privileges: privileges.value,
      roles: inheritedRoles.value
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

  const canSubmit = computed(() =>
    mode === 'create' ? roleName.value.trim().length > 0 && db.value.trim().length > 0 : true
  );

  function addRow(): void {
    privRows.update((prev) => [
      ...prev,
      { id: crypto.randomUUID(), resource: { db: db.value, collection: '' }, actions: [] }
    ]);
  }

  function removeRow(id: string): void {
    privRows.update((prev) => prev.filter((r) => r.id !== id));
  }

  function setRowResource(id: string, resource: ResourceSpec): void {
    privRows.update((prev) => prev.map((r) => (r.id === id ? { ...r, resource } : r)));
  }

  function toggleRowAction(id: string, action: string): void {
    privRows.update((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const has = r.actions.includes(action);
        return {
          ...r,
          actions: has ? r.actions.filter((a) => a !== action) : [...r.actions, action]
        };
      })
    );
  }

  function toggleRowGroup(id: string, groupActions: string[], next: boolean): void {
    privRows.update((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const set = new Set(r.actions);
        for (const a of groupActions) {
          if (next) set.add(a);
          else set.delete(a);
        }
        return { ...r, actions: [...set] };
      })
    );
  }

  async function submit(): Promise<void> {
    try {
      if (mode === 'create') {
        await createRole.run({
          connectionId,
          db: db.value.trim(),
          role: roleName.value.trim(),
          privileges: privileges.value,
          roles: inheritedRoles.value
        });
        ctx.deps.toast.success(`Role "${db.value.trim()}.${roleName.value.trim()}" created`);
      } else if (props.role) {
        await setRolePrivileges.run({
          connectionId,
          role: props.role.role,
          db: props.role.db,
          privileges: privileges.value
        });
        await setRoleInheritedRoles.run({
          connectionId,
          role: props.role.role,
          db: props.role.db,
          roles: inheritedRoles.value
        });
        ctx.deps.toast.success(`Role "${props.role.db}.${props.role.role}" updated`);
      }
      // Both: `listRoles`, and `listUsers` because a role rename or privilege change shows up in
      // the users table's role badges. The `await` on the second keeps the modal open across the
      // refresh; the first is fire-and-forget.
      bindFor(ctx.deps.trpc, rolesQuery).invalidateAll();
      await bindFor(ctx.deps.trpc, usersListQuery).invalidateAll();
      ctx.deps.modals.close(modalId);
    } catch {
      // Errors already surfaced by each mutation's onError toast.
    }
  }

  return {
    mode,
    connectionName: props.connectionName,
    isAtlasManaged,
    modalId,
    roleName,
    db,
    privRows,
    inheritedRoles,
    availableRoles,
    canSubmit,
    shellCommand,
    copyShellCommand,
    isPending,
    addRow,
    removeRow,
    setRowResource,
    toggleRowAction,
    toggleRowGroup,
    submit,
    closeModal: (id: string) => ctx.deps.modals.close(id)
  };
});
