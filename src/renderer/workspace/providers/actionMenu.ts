/**
 * Menu rows built from action descriptors, and the one dispatch behind them. A surface makes an
 * `ActionMenu` over its registry, a handler per action ID and a check that the target still exists.
 * `row` builds a row (label, feature ID, danger, action ID, and a disabled reason); a click goes
 * through `dispatch`, which checks the target and availability again before calling the handler, so
 * a row never runs on a target that left while the menu was open. Plain data; the app layer draws
 * icons (`workspace/menus/actionMenuSections.tsx`).
 */

import type { ToastService } from '@renderer/platform/services';
import type {
  ActionAvailability,
  ActionDescriptor,
  ActionIconToken,
  ActionRegistry
} from './providerActions';

/** One menu row, as data. */
export interface ActionMenuRow {
  /** The row's ID in its menu (a test ID and the focus key). */
  readonly id: string;
  readonly label: string;
  /** The registered action the row runs. A submenu's parent and a separator run none. */
  readonly actionId?: string;
  readonly icon?: ActionIconToken;
  readonly shortcut?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** Why a disabled row is off. */
  readonly disabledReason?: string;
  /** A short note the row shows beside its label, such as "Connects first". */
  readonly hint?: string;
  readonly featureId?: string;
  readonly separator?: boolean;
  /** A setting's row: on or off (`menuitemcheckbox`, with a check mark when on). */
  readonly checked?: boolean;
  readonly children?: readonly ActionMenuRow[];
  readonly onClick?: () => unknown;
}

export interface ActionMenuSection {
  readonly id: string;
  readonly items: readonly ActionMenuRow[];
  readonly title?: string;
}

/** A handler per action ID: the surface's existing function, given the captured target. */
export type ActionHandlers<Target> = Readonly<
  Record<string, (target: Target, arg?: unknown) => unknown>
>;

export interface ActionRowOptions {
  /** The row's ID in its menu; the action ID when it is not set. */
  readonly rowId?: string;
  /** A label for this menu, where the descriptor's is too general ("Refresh Databases"). */
  readonly label?: string;
  readonly shortcut?: string;
  /** Show the descriptor's icon on the row. */
  readonly icon?: boolean;
  readonly hint?: string;
  /** A value the handler takes after the target, such as a snippet's code. */
  readonly arg?: unknown;
  /** A setting's state: the row draws checked or not. */
  readonly checked?: boolean;
}

export interface ActionMenu<TargetKind extends string, Target> {
  readonly registry: ActionRegistry<TargetKind, Target>;
  /**
   * Whether the action can run on the target now: not when the target left, not when the action
   * does not act on the target's kind, and not when its rule says no.
   */
  availability(id: string, target: Target): ActionAvailability;
  /** Run the action on the target when it can run now; answers whether it ran. */
  dispatch(id: string, target: Target, arg?: unknown): boolean;
  /** The menu row of the action on the target. An ID the registry does not hold throws. */
  row(id: string, target: Target, options?: ActionRowOptions): ActionMenuRow;
}

const NOT_RUN = Symbol('not run');
const GONE: ActionAvailability = { ok: false, reason: 'This item is no longer there' };
const WRONG_KIND: ActionAvailability = { ok: false, reason: 'This action is not available here' };

export function createActionMenu<TargetKind extends string, Target>(options: {
  registry: ActionRegistry<TargetKind, Target>;
  handlers: ActionHandlers<Target>;
  /** The kind of a target, checked against the descriptor's `targets`. */
  kindOf: (target: Target) => TargetKind;
  /** Whether the target is still there; every target is when it is not set. */
  isLive?: (target: Target) => boolean;
  /**
   * Says why a row's click ran nothing: the target left, or the rule said no, after the menu drew
   * the row. A click that races an invalidation says the action is unavailable.
   * `dispatch` says nothing: a key that dispatches reads its answer.
   */
  toast?: Pick<ToastService, 'info'>;
}): ActionMenu<TargetKind, Target> {
  const { registry, handlers, kindOf, isLive, toast } = options;

  function availability(id: string, target: Target): ActionAvailability {
    const descriptor = registry.get(id);
    if (!descriptor) return registry.availability(id, target);
    if (!descriptor.targets.includes(kindOf(target))) return WRONG_KIND;
    if (isLive && !isLive(target)) return GONE;
    return registry.availability(id, target);
  }

  /** The handler's result, or `NOT_RUN` when the action cannot run on the target now. */
  function run(id: string, target: Target, arg?: unknown): unknown {
    const handler = handlers[id];
    if (!handler || !availability(id, target).ok) return NOT_RUN;
    return handler(target, arg);
  }

  function dispatch(id: string, target: Target, arg?: unknown): boolean {
    return run(id, target, arg) !== NOT_RUN;
  }

  function row(id: string, target: Target, rowOptions: ActionRowOptions = {}): ActionMenuRow {
    const descriptor: ActionDescriptor<TargetKind, Target> | undefined = registry.get(id);
    if (!descriptor) throw new Error(`Action ${id} is not registered`);
    const label = rowOptions.label ?? descriptor.label;
    const state = availability(id, target);
    return {
      id: rowOptions.rowId ?? id,
      label,
      actionId: id,
      ...(rowOptions.icon ? { icon: descriptor.icon } : {}),
      ...(rowOptions.shortcut ? { shortcut: rowOptions.shortcut } : {}),
      ...(descriptor.danger ? { danger: true } : {}),
      ...(descriptor.featureId ? { featureId: descriptor.featureId } : {}),
      ...(rowOptions.hint ? { hint: rowOptions.hint } : {}),
      ...(rowOptions.checked === undefined ? {} : { checked: rowOptions.checked }),
      ...(state.ok ? {} : { disabled: true, disabledReason: state.reason }),
      // The click answers the handler's result (a test awaits it); `Menu` ignores it.
      onClick: () => {
        const result = run(id, target, rowOptions.arg);
        if (result !== NOT_RUN) return result;
        const now = availability(id, target);
        if (!now.ok) toast?.info(`${label} unavailable`, { detail: now.reason });
        return undefined;
      }
    };
  }

  return { registry, availability, dispatch, row };
}
