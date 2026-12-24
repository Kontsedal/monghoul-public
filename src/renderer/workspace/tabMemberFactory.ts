/**
 * The tab-controller member factory shared by `appController`'s `ctx.collection(tabs)` and
 * `detachedController`'s one-member collection: the surface registry
 * (`providers/providerRegistry.ts`) names the controller for `tabMeta[id].type`, with its fallback
 * for unknown types. `initialActive` is a parameter because the roots seed it differently
 * (`appController` peeks its shell so the active tab starts awake; a detached window's one tab is
 * always active). Props carry only `{ tabId }` and that seed; each controller reads its body
 * through its own `tabGetQuery`.
 */
import {
  SHIPPED_SURFACES,
  type SurfaceController,
  type SurfaceMemberProps,
  type SurfaceRegistry,
  type TabMemberApi
} from '@renderer/workspace/surfaces/providerRegistry';
import type { TabType } from '@shared/types';

export type { TabMemberApi };

/** One tab's identity in a collection source — identity only, no body. */
export type TabCollectionItem = { id: string; type: TabType };

/** Build the `{ controller, props }` a `ctx.collection` factory returns for one shipped tab. */
export function tabMemberFactory(
  item: TabCollectionItem,
  initialActive: boolean
): { controller: SurfaceController<TabMemberApi>; props: SurfaceMemberProps };
/** The same, through `registry`: a member's api is that registry's own. */
export function tabMemberFactory<Api>(
  item: { id: string; type: string },
  initialActive: boolean,
  registry: SurfaceRegistry<Api>
): { controller: SurfaceController<Api>; props: SurfaceMemberProps };
export function tabMemberFactory(
  item: { id: string; type: string },
  initialActive: boolean,
  registry: SurfaceRegistry<unknown> = SHIPPED_SURFACES
): { controller: SurfaceController<unknown>; props: SurfaceMemberProps } {
  return registry.member(item.type, { tabId: item.id, initialActive });
}
