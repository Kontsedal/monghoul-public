/**
 * MongoDB's navigation member. One per connection, built by the
 * navigation host when the connection row first expands. It owns the connection's open listings:
 * one listing member per expanded list of this connection (the connection row's databases, each
 * database row's collections). The host suspends the member while its connection row is
 * collapsed, which pauses those reads and keeps the expansion; a profile delete disposes it.
 *
 * The sidebar catalog folds every member's pages and details into the maps the tree reads.
 */
import { computed, createQuery, defineController, type ReadSignal } from '@kontsedal/olas-core';
import {
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { offerMapScan } from '@renderer/features/tips/scanOffer';
import type {
  NavigationMemberApi,
  NavigationMemberProps
} from '@renderer/workspace/providers/navigation/providerNavigationTypes';
import type {
  MongoCatalogPage,
  MongoDescriptionsPage
} from '@shared/providers/mongodb/mongoCatalog';
import { type ListingKey, listingKeyOf } from './sidebar.listings';

/** `offer`: the user opened this list now, so a database list may offer a scan. */
type ListingProps = ListingKey & { offer: boolean };

const listingMember = defineController((ctx, props: ListingProps) => {
  const key = (): [string, string | null] => [props.connectionId, props.database];
  // A database the user opened in the tree: offer to scan it for its map once.
  if (props.offer && props.database !== null) {
    // The offer is a hint: a failure shows nothing and never reaches the tree.
    offerMapScan(ctx.deps, { connectionId: props.connectionId, dbName: props.database }).catch(
      () => {}
    );
  }
  const sub = createQuery(ctx, catalogListQuery, { key });
  const details = createQuery(ctx, catalogDescriptionsQuery, { key });
  return {
    listId: props.listId,
    page: computed<MongoCatalogPage | undefined>(() => sub.data.value),
    descriptions: computed<MongoDescriptionsPage | undefined>(() => details.data.value)
  };
});

export interface MongoNavigationApi extends NavigationMemberApi {
  readonly providerId: 'mongodb';
  readonly mode: 'tree';
  /** The page of each open list of this connection, by the list's tree ID. */
  readonly pages: ReadSignal<ReadonlyMap<string, MongoCatalogPage>>;
  /** The details of each open list of this connection, by the list's tree ID. */
  readonly descriptions: ReadSignal<ReadonlyMap<string, MongoDescriptionsPage>>;
}

const NO_PAGES: ReadonlyMap<string, MongoCatalogPage> = new Map();
const NO_DESCRIPTIONS: ReadonlyMap<string, MongoDescriptionsPage> = new Map();

export const mongoNavigationController = defineController(
  (ctx, props: NavigationMemberProps): MongoNavigationApi => {
    /** The open lists of this connection. One identity while the set does not change. */
    let previousKeys: ListingKey[] = [];
    const openListings = computed<ListingKey[]>(() => {
      const keys = props.expandedItems.value
        .map(listingKeyOf)
        .filter(
          (key): key is ListingKey => key !== undefined && key.connectionId === props.connectionId
        );
      const same =
        keys.length === previousKeys.length &&
        keys.every((key, i) => key.listId === previousKeys[i]?.listId);
      if (!same) previousKeys = keys;
      return previousKeys;
    });

    // The lists open when this member is built came back from the last session: the tree
    // restored them, so they offer no scan. A restored list the user closes and opens again does.
    const restored = new Set(openListings.peek().map((key) => key.listId));
    ctx.effect(() => {
      const open = new Set(openListings.value.map((key) => key.listId));
      for (const listId of restored) if (!open.has(listId)) restored.delete(listId);
    });

    const lists = ctx.collection({
      source: openListings,
      keyOf: (key: ListingKey) => key.listId,
      controller: listingMember,
      propsOf: (key: ListingKey): ListingProps => ({ ...key, offer: !restored.has(key.listId) })
    });

    const pages = computed<ReadonlyMap<string, MongoCatalogPage>>(() => {
      const items = lists.items.value;
      if (items.length === 0) return NO_PAGES;
      const byList = new Map<string, MongoCatalogPage>();
      for (const member of items) {
        const page = member.api.page.value;
        if (page) byList.set(member.api.listId, page);
      }
      return byList;
    });

    const descriptions = computed<ReadonlyMap<string, MongoDescriptionsPage>>(() => {
      const items = lists.items.value;
      if (items.length === 0) return NO_DESCRIPTIONS;
      const byList = new Map<string, MongoDescriptionsPage>();
      for (const member of items) {
        const page = member.api.descriptions.value;
        if (page) byList.set(member.api.listId, page);
      }
      return byList;
    });

    return {
      connectionId: props.connectionId,
      providerId: 'mongodb',
      mode: 'tree',
      pages,
      descriptions
    };
  }
);

/** A member api is MongoDB's tree: the catalog folds only these. */
export function isMongoNavigation(api: NavigationMemberApi): api is MongoNavigationApi {
  return api.providerId === 'mongodb' && api.mode === 'tree';
}
