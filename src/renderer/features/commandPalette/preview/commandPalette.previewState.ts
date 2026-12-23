/**
 * The command palette's preview pane state: the list the selected row's details are in, the two
 * reads of that list, and the pane's contents. A sibling module on the controller's `ctx`
 * (`client-architecture.md` "Splitting a big controller"). Nothing here fetches for a SQL object:
 * its preview reads the local index only.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { getDefaultCodeFor } from '@renderer/workspace/snippetCode';
import type { MongoCachedResource } from '@shared/providers/mongodb/mongoCatalog';
import type { createPaletteSources } from '../commandPalette.sources';
import type { ConnectionTreeNode, PaletteCandidate } from '../commandPalette.types';
import { buildPreview } from './commandPalette.preview';

type PaletteSources = ReturnType<typeof createPaletteSources>;

const EMPTY: never[] = [];

/** What the pane reads off the controller. */
export interface PreviewStateCollaborators {
  selectedResult: ReadSignal<PaletteCandidate | null>;
  previewOpen: ReadSignal<boolean>;
  connections: PaletteSources['connectionsSubscription'];
  resources: PaletteSources['resourcesSubscription'];
  snippets: PaletteSources['snippetsSubscription'];
  /** The SQL and Redis profiles' cached databases, for a connection row. */
  databases: PaletteSources['databasesSubscription'];
  /** The row's second verb as the user's keys show it. */
  secondaryChord: () => string;
}

export function createPreviewState(ctx: Ctx, collaborators: PreviewStateCollaborators) {
  const {
    selectedResult,
    previewOpen,
    connections,
    resources,
    snippets,
    databases,
    secondaryChord
  } = collaborators;

  /**
   * The list the selected row's details are in: a collection's database,
   * or a database's connection. Read only while the pane is open.
   */
  const previewList = computed<[string, string | null] | undefined>(() => {
    const result = selectedResult.value;
    if (!previewOpen.value || !result?.connectionId) return undefined;
    // Only a MongoDB row has a description to read: a SQL object, a Redis database or key has
    // none.
    if (result.kind === 'mongoCollection' && result.dbName) {
      return [result.connectionId, result.dbName];
    }
    if (result.kind === 'mongoDatabase') return [result.connectionId, null];
    return undefined;
  });
  const previewDetailsSubscription = createQuery(ctx, catalogDescriptionsQuery, {
    key: (): [string, string | null] => previewList.value ?? ['', null],
    enabled: () => previewList.value !== undefined
  });
  /** A collection's stored fields, from its database's schemas. */
  const previewSchemasSubscription = createQuery(ctx, dbSchemasQuery, {
    key: (): [string, string] => {
      const list = previewList.value;
      return list && list[1] !== null ? [list[0], list[1]] : ['', ''];
    },
    enabled: () => previewList.value !== undefined && previewList.value[1] !== null
  });

  /**
   * The pane's contents. Gated on `previewOpen` so a hidden pane costs nothing — a `computed`
   * nobody reads never runs.
   */
  const preview = computed(() => {
    if (!previewOpen.value) return null;
    const list = previewList.value;
    return buildPreview(
      selectedResult.value,
      (connections.data.value ?? EMPTY) as ConnectionTreeNode[],
      {
        resources: (resources.data.value ?? EMPTY) as MongoCachedResource[],
        descriptions: list ? previewDetailsSubscription.data.value : undefined,
        dbSchemas: list && list[1] !== null ? previewSchemasSubscription.data.value : undefined,
        providerDatabases: databases.data.value ?? EMPTY
      },
      (collectionName: string) => getDefaultCodeFor(snippets.data.peek(), collectionName),
      secondaryChord()
    );
  });

  return { preview };
}
