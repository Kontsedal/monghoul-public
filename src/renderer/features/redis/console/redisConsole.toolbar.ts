/** A Redis console's toolbar: the query toolbar with the console's connection and databases. */
import { type Ctx, computed, createQuery, type ReadSignal, signal } from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  createProviderToolbar,
  type DropdownOption,
  type ProviderToolbarInputs
} from '@renderer/features/sqlQuery/toolbar/providerQuery.toolbar';

/** What the console gives its toolbar; the rest is the same for every console. */
interface ConsoleToolbarInputs
  extends Required<
    Pick<
      ProviderToolbarInputs,
      'tabId' | 'phase' | 'unavailable' | 'underReview' | 'flush' | 'favoriteId' | 'title'
    >
  > {
  connectionId: ReadSignal<string | undefined>;
  text: ReadSignal<string>;
  /** The console's database, which its select lists even when the listing lacks it. */
  database: ReadSignal<string>;
}

export function createConsoleToolbar(ctx: Ctx, inputs: ConsoleToolbarInputs) {
  const {
    tabId,
    connectionId,
    text,
    database,
    phase,
    unavailable,
    underReview,
    flush,
    favoriteId,
    title
  } = inputs;
  const offsets = signal<
    { selectionStart: number; selectionEnd: number; several?: true } | undefined
  >(undefined);
  ctx.onDispose(ctx.deps.editorBuffer.onSqlOffsets(tabId, (next) => offsets.set(next)));
  const hasSelection = computed(() => {
    const at = offsets.value;
    return at !== undefined && at.selectionStart !== at.selectionEnd;
  });
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  /** The tab's profile, its one option: a console does not move. */
  const connections = computed<DropdownOption[]>(() => {
    const id = connectionId.value;
    const row = (summaries.data.value ?? []).find((summary) => summary.id === id);
    return id === undefined
      ? []
      : [{ value: id, label: row?.name ?? id, ...(row?.color ? { color: row.color } : {}) }];
  });
  /** The databases the cached listing names, read with no server read. */
  const cachedDatabases = signal<readonly string[]>([]);
  ctx.effect(() => {
    const id = connectionId.value;
    // The effect reads only the profile, so it runs once for each profile the tab has.
    if (id === undefined) return;
    void ctx.deps.trpc.providerCatalog.redisListDatabases
      .query({ connectionId: id, refresh: false })
      .then((page) => cachedDatabases.set(page.items.map((item) => item.name)))
      .catch(() => {});
  });
  /** The cached databases and the console's own, in numeric order. */
  const databases = computed<readonly string[]>(() =>
    [...new Set([...cachedDatabases.value, database.value])].sort((a, b) => Number(a) - Number(b))
  );
  const off = signal(false);
  return createProviderToolbar(ctx, {
    tabId,
    phase,
    hasSelection,
    several: computed(() => offsets.value?.several === true),
    runLabel: computed(() => (hasSelection.value ? 'Run selection' : 'Run command')),
    cursorUnit: 'command',
    request: computed(() => ({ text: text.value })),
    connections,
    databases,
    databaseLabel: (name) => `db${name}`,
    schemas: signal<readonly string[]>([]),
    hasSchemas: off,
    unavailable,
    providerId: signal('redis'),
    underReview,
    scripts: off,
    // Favorites: the console's own lane writes the text first.
    favorites: signal(true),
    flush,
    explain: off,
    dateHelper: off,
    favoriteId,
    title
  });
}
