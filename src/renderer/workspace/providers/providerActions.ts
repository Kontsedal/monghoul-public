/**
 * The action registry. An action is a thing a user can do from a menu, the palette or a key. Its
 * descriptor names it with its ID (`<owner>.<object>.<verb>`), and carries its label, an icon
 * token the view maps to an icon, its debloater feature ID, the kinds of target it acts on, and,
 * when it can be off, a rule that answers why.
 *
 * A surface registers a handler per action ID beside its descriptors, and its menu rows dispatch
 * through `workspace/providers/actionMenu.ts`. An existing
 * keybinding `CommandId` that names the action is its ID, and an action keeps its feature ID, so no
 * saved shortcut or hidden feature needs a rename.
 */

/** An icon a descriptor names; the view maps the token to the icon it draws. */
export type ActionIconToken =
  | 'connect'
  | 'disconnect'
  | 'create'
  | 'refresh'
  | 'monitor'
  | 'users'
  | 'import'
  | 'export'
  | 'map'
  | 'size'
  | 'rename'
  | 'drop'
  | 'edit'
  | 'delete'
  | 'open'
  | 'snippet'
  | 'schema'
  | 'pin'
  | 'unpin'
  | 'generate'
  | 'index'
  | 'validation'
  | 'clear'
  | 'copy'
  | 'settings'
  | 'run'
  | 'stop'
  | 'explain'
  | 'runScript'
  | 'clone'
  | 'reveal'
  | 'splitRight'
  | 'splitDown'
  | 'move'
  | 'detach'
  | 'close'
  | 'closeOthers'
  | 'ai'
  | 'scan'
  | 'resume'
  | 'image'
  | 'markdown'
  | 'json'
  | 'password'
  | 'filter'
  | 'unset'
  | 'key'
  | 'select'
  | 'insert'
  | 'undo'
  | 'diff'
  | 'fitWidth'
  /** A SQL result's Exclude This Value and its query sorts. */
  | 'exclude'
  | 'sortAsc'
  | 'sortDesc';

/** Whether an action can run on a target now, and why not. */
export type ActionAvailability =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface ActionDescriptor<TargetKind extends string = string, Target = unknown> {
  /** `<owner>.<object>.<verb>`. */
  readonly id: string;
  readonly label: string;
  readonly icon: ActionIconToken;
  /** The debloater feature that hides the action's menu rows. */
  readonly featureId?: string;
  /** The kinds of target the action acts on. */
  readonly targets: readonly TargetKind[];
  readonly danger?: boolean;
  /** When the action can be off: the reason it is off for this target. */
  readonly availability?: (target: Target) => ActionAvailability;
}

export interface ActionRegistry<TargetKind extends string, Target> {
  /** The descriptor of `id`, or `undefined` for an ID this registry does not hold. */
  get(id: string): ActionDescriptor<TargetKind, Target> | undefined;
  /** Every registered ID, in registration order. */
  readonly ids: readonly string[];
  /**
   * Whether the action can run on the target: `ok` for an action with no rule, and not `ok` for
   * an ID the registry does not hold.
   */
  availability(id: string, target: Target): ActionAvailability;
}

const AVAILABLE: ActionAvailability = { ok: true };
const UNKNOWN: ActionAvailability = { ok: false, reason: 'This action is not available here' };

/** A registry over `entries`. A duplicate ID throws: the second would hide the first. */
export function createActionRegistry<TargetKind extends string, Target>(
  entries: readonly ActionDescriptor<TargetKind, Target>[]
): ActionRegistry<TargetKind, Target> {
  const byId = new Map<string, ActionDescriptor<TargetKind, Target>>();
  for (const entry of entries) {
    if (byId.has(entry.id)) throw new Error(`Action ${entry.id} is registered twice`);
    byId.set(entry.id, entry);
  }
  return {
    get: (id) => byId.get(id),
    ids: [...byId.keys()],
    availability: (id, target) => {
      const entry = byId.get(id);
      if (!entry) return UNKNOWN;
      return entry.availability?.(target) ?? AVAILABLE;
    }
  };
}
