/**
 * The contract of a provider's native navigation. A provider registers how its connections
 * navigate: a `tree` (MongoDB's databases
 * and collections), `entry-points` (a flat list, such as a key browser's), or `none`. The host
 * builds one member per connection from the registration and owns its lifetime; the member owns
 * the connection's reads.
 */
import type { ControllerDef, ReadSignal } from '@kontsedal/olas-core';

/**
 * What a navigation row is. A `resource` is a thing in the database a user can act on. A `group`
 * gathers resources with no resource of its own, an `entry-point` opens a surface, and a `status`
 * row says what a list holds (loading, empty, failed). Only a resource takes a menu, a run, a drag
 * or a pin.
 */
export type NavigationEntryKind = 'resource' | 'group' | 'entry-point' | 'status';

/** How a provider's connections navigate. */
export type NavigationMode = 'tree' | 'entry-points' | 'none';

/** The props the host gives every member: its connection, and the shared expansion to read. */
export interface NavigationMemberProps {
  connectionId: string;
  /** The tree's expanded row IDs. A member reads the ones of its own connection. */
  expandedItems: ReadSignal<readonly string[]>;
  /** Expands rows: a member restores the expansion it saved. */
  expandItems?: (ids: string[]) => void;
}

/** What every member answers, whatever its provider. */
export interface NavigationMemberApi {
  readonly connectionId: string;
  readonly providerId: string;
  readonly mode: Exclude<NavigationMode, 'none'>;
}

/** A member's controller, as a registration names it. */
export type NavigationController<Api extends NavigationMemberApi = NavigationMemberApi> =
  ControllerDef<NavigationMemberProps, Api>;

/** One provider's registration. `none` builds no member. */
export type ProviderNavigationRegistration =
  | {
      readonly providerId: string;
      readonly mode: 'tree' | 'entry-points';
      readonly controller: NavigationController;
    }
  | { readonly providerId: string; readonly mode: 'none' };
