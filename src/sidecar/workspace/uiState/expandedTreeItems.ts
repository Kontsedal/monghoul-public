/**
 * Which saved expansion IDs (`ui_state.expanded_tree_items`) belong to one profile. A profile
 * delete removes them, so a later profile can never open with them.
 * The rule that names an ID's profile, `profileOfTreeId`, is in `@shared/tree/treeIdProfile`: the
 * sidebar prunes its expansion in memory by the same rule.
 */
import { profileOfTreeId } from '@shared/tree/treeIdProfile';

export { profileOfTreeId };

/** Whether the expansion ID `treeId` is a row of the profile `connectionId`. */
export function isProfileTreeId(treeId: unknown, connectionId: string): boolean {
  return profileOfTreeId(treeId) === connectionId;
}
