/**
 * Pure helpers for the Roles detail pane.
 *
 * The interesting one is `mergePrivileges`. MongoDB's `rolesInfo` with
 * `showPrivileges` returns two lists: `privileges` (granted on this role directly) and
 * `inheritedPrivileges` (the **effective** set, already flattened across the whole
 * inheritance chain). Rendering only the second answers "what can this role do" but
 * not "why", and rendering only the first is actively misleading for a role whose
 * power is entirely inherited — which is the common case for a role built out of
 * built-ins. So the pane needs both, per action, which is what this produces.
 */
import type { MongoPrivilege, ResourceSpec } from '@shared/types';

/** One action on a resource, and whether it came from an inherited role. */
export interface PrivilegeAction {
  action: string;
  inherited: boolean;
}

/** Every action that applies to one resource, direct and inherited together. */
export interface MergedPrivilege {
  label: string;
  actions: PrivilegeAction[];
}

/**
 * The shell's own `db.collection` idiom, because that is what the actions are written
 * against. An empty string is MongoDB's wildcard in both positions.
 */
export const resourceLabel = (resource: ResourceSpec): string => {
  if ('cluster' in resource) return 'cluster';
  if ('anyResource' in resource) return 'anyResource';
  const db = resource.db || '*';
  const collection = resource.collection || '*';
  return `${db}.${collection}`;
};

/**
 * Effective privileges per resource, each action marked with where it came from.
 *
 * `effective` is the source of truth for *what applies* — a resource or action absent
 * from it does not apply, whatever `direct` says — so `direct` is only ever consulted
 * to decide `inherited`. A resource in `direct` but not `effective` cannot happen
 * against a real server (the effective set is a superset by construction) and is
 * dropped rather than invented back.
 */
export const mergePrivileges = (
  direct: MongoPrivilege[] | undefined,
  effective: MongoPrivilege[] | undefined
): MergedPrivilege[] => {
  const directActions = new Map<string, Set<string>>();
  for (const privilege of direct ?? []) {
    const key = resourceLabel(privilege.resource);
    const set = directActions.get(key) ?? new Set<string>();
    for (const action of privilege.actions) set.add(action);
    directActions.set(key, set);
  }

  const byResource = new Map<string, Set<string>>();
  for (const privilege of effective ?? []) {
    const key = resourceLabel(privilege.resource);
    const set = byResource.get(key) ?? new Set<string>();
    for (const action of privilege.actions) set.add(action);
    byResource.set(key, set);
  }

  return [...byResource.entries()]
    .map(([label, actions]) => ({
      label,
      actions: [...actions].sort().map((action) => ({
        action,
        inherited: !directActions.get(label)?.has(action)
      }))
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
};

/** How many of the merged actions are inherited rather than granted directly. */
export const countInherited = (merged: MergedPrivilege[]): number =>
  merged.reduce((n, p) => n + p.actions.filter((a) => a.inherited).length, 0);

/** Total actions across every resource — the "can do" number the pane leads with. */
export const countActions = (merged: MergedPrivilege[]): number =>
  merged.reduce((n, p) => n + p.actions.length, 0);
