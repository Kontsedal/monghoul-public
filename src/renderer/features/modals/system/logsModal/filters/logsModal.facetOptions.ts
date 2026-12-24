/** The options of the Connection, Collection and Database type controls, from the server's facets. */
import type { ReadSignal } from '@kontsedal/olas-core';
import { computed } from '@kontsedal/olas-core';
import {
  collectionOptions,
  connectionColorMap,
  connectionOptions,
  providerOptions
} from '../logsModal.helpers';
import type { LogsFilterState } from './logsModal.filters';

/** What the logs hold, as the server counts it. */
interface LogFacets {
  connections: Parameters<typeof connectionOptions>[2];
  collections: readonly string[];
  providers: readonly string[];
}

export interface FacetOptionsCollaborators
  extends Pick<LogsFilterState, 'connectionFilter' | 'collectionFilter' | 'providerFilter'> {
  facets: ReadSignal<LogFacets | undefined>;
  /** Every engine's profile summaries. */
  connections: ReadSignal<Parameters<typeof connectionOptions>[0]>;
}

export function createFacetOptions(collaborators: FacetOptionsCollaborators) {
  const { connectionFilter, collectionFilter, providerFilter, facets, connections } = collaborators;

  const connectionSelectOptions = computed(() =>
    connectionOptions(connections.value, connectionFilter.value, facets.value?.connections)
  );
  const connectionColors = computed(() => connectionColorMap(connections.value));

  /** The database types the logs hold, from the server's facet. */
  const providerFilterOptions = computed(() =>
    providerOptions(facets.value?.providers ?? [], providerFilter.value)
  );
  const showProviderFilter = computed(
    () => (facets.value?.providers.length ?? 0) > 1 || providerFilter.value !== 'all'
  );

  const collectionFilterOptions = computed(() => {
    const names = [...(facets.value?.collections ?? [])];
    const selected = collectionFilter.value;
    if (selected !== 'all' && !names.includes(selected)) names.push(selected);
    return collectionOptions(names.sort());
  });

  return {
    collectionOptions: collectionFilterOptions,
    providerOptions: providerFilterOptions,
    showProviderFilter,
    /** The connection filter's options and the per-row colour dot. */
    connectionSelectOptions,
    connectionColors
  };
}
