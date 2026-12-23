/** What the result viewer reads: the tab's connection, and the stored result's parts. */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { profileMissing, profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import type { QueryTab } from '@shared/types';
import { readTargetOf, resultGeneration, writeAuthorityOf } from '../resultViewer.source';

/** One array every time, so the view does not churn. */
const NO_SCHEMAS: DbSchema[] = [];

export function createConnectionReads(ctx: Ctx, tab: ReadSignal<QueryTab>) {
  /** The tab's connection name, and the source profile's protection and revision for writes. */
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  const connection = computed(() =>
    connectionsSub.data.value?.find((c) => c.id === tab.value.connectionId)
  );
  const connectionName = computed<string | undefined>(() => connection.value?.name);
  /** The tab's profile is gone: nothing reads its schemas or map hints. */
  const connectionGone = computed(() =>
    profileMissing(connectionsSub.data.value, tab.value.connectionId)
  );
  /** Enum suggestions, gated on a connection and database. */
  const dbSchemasSub = createQuery(ctx, dbSchemasQuery, {
    key: () => [tab.value.connectionId, tab.value.dbName] as [string, string],
    enabled: () => !!tab.value.connectionId && !!tab.value.dbName && !connectionGone.value
  });
  const dbSchemas = computed<DbSchema[]>(() => dbSchemasSub.data.value ?? NO_SCHEMAS);

  return { profiles: connectionsSub.data, connectionName, dbSchemas };
}

export function createResultReads(
  tab: ReadSignal<QueryTab>,
  profiles: ReturnType<typeof createConnectionReads>['profiles']
) {
  const resultValue = computed(() => {
    const result = tab.value?.result;
    // The exact types the sidecar stored beside the value: indexed once per value,
    // for the edit and copy paths. A result with none indexes nothing.
    indexExactTypes(result?.value, result?.exactTypes, result?.exactTypesTruncated === true);
    return result?.value;
  });
  /**
   * A failed run renders the error, so a failure must not re-pick a view or dispose the user's
   * view.
   */
  const resultError = computed(() => tab.value?.result?.error);
  const resultHasMore = computed(() => tab.value?.result?.hasMore);
  const resultExecuting = computed(() => tab.value?.result?.executing);
  const resultStartedAt = computed(() => tab.value?.result?.startedAt);
  const collectionName = computed(() => tab.value?.result?.collectionName);
  const initialTreeConfig = computed(() => tab.value?.treeConfig);

  /** `generation` binds menus and selection; `writeAuthority` is where a document write goes. */
  const generation = computed(() => resultGeneration(tab.value?.result));
  const writeAuthority = computed(() => writeAuthorityOf(tab.value?.result, profiles.value));
  const readTarget = computed(() => readTargetOf(tab.value?.result, tab.value));

  return {
    resultValue,
    resultError,
    resultHasMore,
    resultExecuting,
    resultStartedAt,
    collectionName,
    initialTreeConfig,
    generation,
    writeAuthority,
    readTarget
  };
}
