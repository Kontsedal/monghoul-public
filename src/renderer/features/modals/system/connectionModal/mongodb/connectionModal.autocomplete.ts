/**
 * The connection editor's autocomplete lists: the edited connection's cached databases and
 * collections that a filter or a write protection does not name yet.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import {
  cachedCollections,
  cachedDatabaseNames,
  cachedResourcesQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import {
  type CatalogDatabase,
  collectionAutocompleteOptions,
  databaseAutocompleteOptions
} from '../connectionModal.helpers';

export interface ConnectionAutocompleteInputs {
  /** The edited connection; undefined when adding. */
  connectionId: string | undefined;
  filteredDatabases: ReadSignal<string[]>;
  filteredCollections: ReadSignal<string[]>;
  protectedDatabases: ReadSignal<string[]>;
  protectedCollections: ReadSignal<string[]>;
}

export function createConnectionAutocomplete(ctx: Ctx, inputs: ConnectionAutocompleteInputs) {
  const {
    connectionId,
    filteredDatabases,
    filteredCollections,
    protectedDatabases,
    protectedCollections
  } = inputs;

  /** The edited connection's cached databases and collections; none when adding. */
  const resourcesSub = createQuery(ctx, cachedResourcesQuery, {
    key: () => [] as [],
    enabled: () => connectionId !== undefined
  });
  const catalogDatabases = computed<CatalogDatabase[] | undefined>(() => {
    const resources = resourcesSub.data.value;
    if (!connectionId || !resources) return undefined;
    const collections = cachedCollections(resources, connectionId);
    return cachedDatabaseNames(resources, connectionId).map((name) => ({
      name,
      collections: collections.filter((c) => c.database === name)
    }));
  });

  /** The cached databases the connection's rule does not name: the tree select's Add list. */
  const dbAutocompleteOptions = computed(() =>
    databaseAutocompleteOptions(catalogDatabases.value, filteredDatabases.value)
  );

  const collectionAutocompleteList = computed(() =>
    collectionAutocompleteOptions(catalogDatabases.value, filteredCollections.value)
  );

  const protectedDbAutocompleteOptions = computed(() =>
    databaseAutocompleteOptions(catalogDatabases.value, protectedDatabases.value)
  );

  const protectedCollAutocompleteOptions = computed(() =>
    collectionAutocompleteOptions(catalogDatabases.value, protectedCollections.value)
  );

  /** For each protected collection, the cached databases that hold one by that name. */
  const protectedCollectionDatabases = computed<Record<string, string[]>>(() => {
    const byName: Record<string, string[]> = {};
    for (const coll of protectedCollections.value) {
      byName[coll] = (catalogDatabases.value ?? [])
        .filter((db) => db.collections.some((c) => c.name === coll))
        .map((db) => db.name);
    }
    return byName;
  });

  return {
    dbAutocompleteOptions,
    collectionAutocompleteList,
    protectedDbAutocompleteOptions,
    protectedCollAutocompleteOptions,
    protectedCollectionDatabases
  };
}
