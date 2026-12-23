/**
 * The navigation host: one member per connection, by connection ID. A member is built when its row
 * first expands and kept while the profile exists, so an unexpanded connection reads nothing. The
 * driver suspends a collapsed connection's member (reads pause, state and row expansion stay) and
 * resumes it on expand; hiding the sidebar suspends the host. A profile that leaves the summaries
 * (deleted anywhere) disposes only its member. The root rows stay the tree's own; a provider with
 * no registered member gets none.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { type NavigationRegistry, SHIPPED_NAVIGATION } from './providerNavigationRegistry';
import type { NavigationMemberApi } from './providerNavigationTypes';

/** The summary fields the host reads: a profile's ID and its provider. */
export interface NavigationProfile {
  id: string;
  providerId: string;
}

export interface NavigationHostCollaborators {
  /** The tree's expanded row IDs. */
  expandedItems: ReadSignal<readonly string[]>;
  /** The profile summaries; `undefined` while they load. */
  profiles: ReadSignal<readonly NavigationProfile[] | undefined>;
  /** The registry; the shipped one unless a test passes its own. */
  registry?: NavigationRegistry;
  /** Expands rows, for a member that restores its saved expansion. */
  expandItems?: (ids: string[]) => void;
}

export interface NavigationHost {
  /** The built members, in the summaries' order. */
  readonly members: ReadSignal<readonly NavigationMemberApi[]>;
  /** The member of a connection, or `undefined` when none is built. */
  member(connectionId: string): NavigationMemberApi | undefined;
  /** Whether the member of a connection is suspended. */
  isSuspended(connectionId: string): boolean;
}

const NO_PROFILES: readonly NavigationProfile[] = [];

export function createNavigationHost(
  ctx: Ctx,
  collaborators: NavigationHostCollaborators
): NavigationHost {
  const { expandedItems, profiles } = collaborators;
  const registry = collaborators.registry ?? SHIPPED_NAVIGATION;

  /** The connections whose rows expanded at least once. A latch: a collapse removes none. */
  const touched = signal<ReadonlySet<string>>(new Set());
  ctx.effect(() => {
    const seen = touched.peek();
    let next: Set<string> | undefined;
    for (const id of expandedItems.value) {
      if (!id.startsWith('connection:')) continue;
      const connectionId = id.slice('connection:'.length);
      if (seen.has(connectionId) || next?.has(connectionId)) continue;
      next ??= new Set(seen);
      next.add(connectionId);
    }
    if (next) touched.set(next);
  });

  /** The profiles to build a member for. The collection keeps a member while its key stays. */
  const built = computed<readonly NavigationProfile[]>(() => {
    const opened = touched.value;
    return (profiles.value ?? NO_PROFILES).filter(
      (profile) => opened.has(profile.id) && registry.modeOf(profile.providerId) !== 'none'
    );
  });

  const collection = ctx.collection({
    source: built,
    keyOf: (profile: NavigationProfile) => profile.id,
    factory: (profile: NavigationProfile) => {
      // `built` holds only providers with a member, so the registry answers one.
      const member = registry.member(profile.providerId, {
        connectionId: profile.id,
        expandedItems,
        ...(collaborators.expandItems ? { expandItems: collaborators.expandItems } : {})
      });
      if (!member) throw new Error(`No navigation for ${profile.providerId}`);
      return member;
    }
  });

  /**
   * The suspend driver: a member runs while its connection row is expanded. `suspendItem` and
   * `resumeItem` return at once when the member is already in that state, so a re-run is a no-op.
   */
  ctx.effect(() => {
    const expanded = new Set(expandedItems.value);
    for (const { key } of collection.items.value) {
      if (expanded.has(encodeTreeId('connection', key))) collection.resumeItem(key);
      else collection.suspendItem(key);
    }
  });

  const members = computed<readonly NavigationMemberApi[]>(() =>
    collection.items.value.map((item) => item.api as NavigationMemberApi)
  );

  return {
    members,
    member: (connectionId) => collection.get(connectionId) as NavigationMemberApi | undefined,
    isSuspended: (connectionId) => collection.isItemSuspended(connectionId)
  };
}
