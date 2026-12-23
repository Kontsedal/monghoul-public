import { computed, createEmitter, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  UNDER_REVIEW_RUN_HINT,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { widthNeeded } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.widths';
import type { RunPhase } from '@renderer/features/sqlQuery/providerQuery.controller';
import { createProviderToolbar } from '@renderer/features/sqlQuery/toolbar/providerQuery.toolbar';
import { UNAVAILABLE } from '@renderer/workspace/providers/runSubmissions';
import {
  EXPLAIN_RUNS_TITLE,
  EXPLAIN_TITLE
} from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { SEVERAL_SELECTIONS_TEXT } from '@shared/query/querySelection';
import { describe, expect, it, vi } from 'vitest';

/** The favorite writes, recorded: their own cases are `favorites.client.test.ts`. */
const favoriteWrites = vi.hoisted(() => ({
  add: vi.fn(async () => ({ id: 'fav-new', name: 'Orders' })),
  sync: vi.fn(async () => {}),
  remove: vi.fn(async () => {})
}));
vi.mock('@renderer/data/writes/favorites', () => ({
  addFavoriteFromTab: favoriteWrites.add,
  syncFavoriteFromTab: favoriteWrites.sync,
  removeFavorite: favoriteWrites.remove
}));

/**
 * The draft's toolbar model: it narrows by MongoDB's budget over the parts a draft has, and the
 * debloater flags reach it as they reach a query tab.
 */

/** The parts of a draft's row, as the model counts them. */
const PARTS = {
  explain: true,
  selectors: true,
  // MongoDB's date helper, in the draft engine's words.
  dateHelper: true,
  builder: false,
  favorites: true,
  replicaSelector: false,
  savedFavorite: false,
  schemaSelector: true
};

function setup(
  hidden: string[] = [],
  phase = signal<RunPhase>('idle'),
  providerId = signal<string | undefined>('postgresql')
) {
  const features = signal<string[]>(hidden);
  const c = createTestController(
    defineController((ctx) =>
      createProviderToolbar(ctx, {
        phase,
        hasSelection: signal(false),
        request: signal(null),
        connections: signal([]),
        databases: signal([]),
        schemas: signal([]),
        providerId,
        tabId: 't1',
        favoriteId: signal<string | undefined>(undefined),
        title: signal('Draft')
      })
    ),
    {
      props: undefined as never,
      deps: {
        events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
        features: { isVisible: (id: string) => !features.value.includes(id) }
      } as never
    }
  );
  return { t: c.api, features, c };
}

describe("the draft's toolbar model", () => {
  it("MongoDB's date helper in the draft engine's words; a narrow row or the debloater drops it", () => {
    const { t, features } = setup();
    t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    expect(t.hideDateHelper.value).toBe(false);
    const helper = t.dateHelper.value!;
    expect(helper.dialect).toBe('postgresql');
    expect(helper.formats.map((f) => f.key)).toEqual(['timestamptz', 'date', 'epoch']);
    helper.setMode('single');
    expect(helper.outputCode.value).toMatch(/^TIMESTAMPTZ '\d{4}-\d{2}-\d{2} 00:00:00\+00'$/);
    // A ClickHouse draft writes ClickHouse's functions (a draft's engine never changes).
    const clickhouse = setup(
      [],
      signal<RunPhase>('idle'),
      signal<string | undefined>('clickhouse')
    );
    clickhouse.t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    const ch = clickhouse.t.dateHelper.value!;
    expect(ch.dialect).toBe('clickhouse');
    expect(ch.formats[0]?.key).toBe('datetime64');
    // The tab record loads after the toolbar: no helper until the engine is known, then its own.
    const late = signal<string | undefined>(undefined);
    const loading = setup([], signal<RunPhase>('idle'), late);
    loading.t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    expect(loading.t.dateHelper.value).toBeNull();
    late.set('clickhouse');
    expect(loading.t.dateHelper.value?.dialect).toBe('clickhouse');
    // The narrow tier and the debloater drop it, as on a query tab.
    t.setToolbarWidth(widthNeeded(PARTS, 'noDateHelper') - 20);
    expect(t.hideDateHelper.value).toBe(true);
    expect(t.dateHelper.value).toBeNull();
    t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    features.set(['editor.dateHelper']);
    expect(t.toolbarVisible.value.dateHelper).toBe(false);
    expect(t.dateHelper.value).toBeNull();
  });

  it('sheds labels, then dropdown icons, then dividers, then the selectors, by the parts it holds', () => {
    const { t } = setup();
    t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    expect(t.hideLabels.value).toBe(false);
    expect(t.showExecuteDivider.value).toBe(true);
    t.setToolbarWidth(widthNeeded(PARTS, 'full') - 20);
    expect(t.hideLabels.value).toBe(true);
    expect(t.hideDropdownIcons.value).toBe(false);
    t.setToolbarWidth(widthNeeded(PARTS, 'noDropdownIcons') - 20);
    expect(t.hideDropdownIcons.value).toBe(true);
    t.setToolbarWidth(widthNeeded(PARTS, 'noDividers') - 20);
    expect(t.hideSelectors.value).toBe(true);
    // No divider dangles after Run and Explain once the selectors are gone.
    expect(t.showExecuteDivider.value).toBe(false);
  });

  it('a divider shows only with the selectors; the debloater flags reach the row', () => {
    const { t, features } = setup();
    expect(t.toolbarVisible.value).toEqual({
      explain: true,
      selectors: true,
      dateHelper: true,
      builder: false,
      favorites: true
    });
    expect(t.showExecuteDivider.value).toBe(true);
    features.set(['editor.selectors', 'editor.explain']);
    expect(t.toolbarVisible.value.selectors).toBe(false);
    expect(t.toolbarVisible.value.explain).toBe(false);
    expect(t.showExecuteDivider.value).toBe(false);
  });

  it('Run says what a click runs, and the longer words count in the width', () => {
    const runLabel = signal('Run');
    const features = signal<string[]>([]);
    const c = createTestController(
      defineController((ctx) =>
        createProviderToolbar(ctx, {
          phase: signal<RunPhase>('idle'),
          hasSelection: signal(false),
          runLabel,
          request: signal(null),
          connections: signal([]),
          databases: signal([]),
          schemas: signal([]),
          providerId: signal<string | undefined>('postgresql'),
          tabId: 't1',
          favoriteId: signal<string | undefined>(undefined),
          title: signal('Draft')
        })
      ),
      {
        props: undefined as never,
        deps: {
          events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
          features: { isVisible: (id: string) => !features.value.includes(id) }
        } as never
      }
    );
    const t = c.api;
    expect(t.runLabel.value).toBe('Run');
    // The width that holds `Run` with labels no longer holds `Run statement`.
    t.setToolbarWidth(widthNeeded(PARTS, 'full'));
    expect(t.hideLabels.value).toBe(false);
    runLabel.set('Run statement');
    expect(t.runLabel.value).toBe('Run statement');
    expect(t.hideLabels.value).toBe(true);
    t.setToolbarWidth(widthNeeded({ ...PARTS, runWords: true }, 'full') + 20);
    expect(t.hideLabels.value).toBe(false);
    // `Run selection` costs the same: the row keeps its tier as the caret moves.
    runLabel.set('Run selection');
    expect(t.hideLabels.value).toBe(false);
  });

  it('Stop says Committing while the COMMIT is out', () => {
    const phase = signal<RunPhase>('running');
    const { t } = setup([], phase);
    expect(t.stopLabel.value).toBe('Stop');
    phase.set('committing');
    expect(t.stopLabel.value).toBe('Committing');
    phase.set('idle');
    expect(t.stopLabel.value).toBe('Stop');
  });
});

describe('a draft that cannot run', () => {
  it('Run and Explain are off while the connection is gone and no move is on', () => {
    const unavailable = signal(true);
    const c = createTestController(
      defineController((ctx) =>
        createProviderToolbar(ctx, {
          phase: signal<RunPhase>('idle'),
          hasSelection: signal(false),
          request: signal({
            version: 1,
            providerId: 'postgresql',
            kind: 'sql',
            database: 'shop',
            schema: null,
            text: 'SELECT 1',
            parameters: []
          }),
          connections: signal([]),
          databases: signal([]),
          schemas: signal([]),
          tabId: 't1',
          favoriteId: signal<string | undefined>(undefined),
          title: signal('Draft'),
          unavailable
        })
      ),
      {
        props: undefined as never,
        deps: {
          events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
          features: { isVisible: () => true }
        } as never
      }
    );
    expect(c.api.isExecuteDisabled.value).toBe(true);
    expect(c.api.isExplainDisabled.value).toBe(true);
    unavailable.set(false);
    expect(c.api.isExecuteDisabled.value).toBe(false);
  });
});

describe("the draft's favorite controls", () => {
  function favoriteSetup(
    favoriteId: string | undefined,
    flush: () => Promise<void>,
    options: { text?: string; unavailable?: boolean; favorites?: boolean } = {}
  ) {
    const hotkey = createEmitter<{ tabId: string }>();
    const calls: string[] = [];
    const c = createTestController(
      defineController((ctx) =>
        createProviderToolbar(ctx, {
          phase: signal<RunPhase>('idle'),
          hasSelection: signal(false),
          request: signal({
            version: 1,
            providerId: 'postgresql',
            kind: 'sql',
            database: 'shop',
            schema: null,
            text: options.text ?? 'SELECT 1',
            parameters: []
          }),
          connections: signal([]),
          databases: signal([]),
          schemas: signal([]),
          tabId: 't1',
          favoriteId: signal<string | undefined>(favoriteId),
          title: signal('Orders'),
          unavailable: signal(options.unavailable ?? false),
          ...(options.favorites === undefined ? {} : { favorites: signal(options.favorites) })
        })
      ),
      {
        props: undefined as never,
        deps: {
          events: { saveFavoriteHotkey: hotkey },
          features: { isVisible: () => true },
          commands: {
            saveLanes: () => ({
              flush: async () => {
                calls.push('flush');
                await flush();
              }
            })
          },
          toast: {
            success: () => calls.push('toast:success'),
            error: () => calls.push('toast:error')
          },
          trpc: {}
        } as never
      }
    );
    return { c, hotkey, calls };
  }

  it('saves after the lane wrote the draft, under the draft title; the key does the same', async () => {
    favoriteWrites.add.mockClear();
    const { c, hotkey, calls } = favoriteSetup(undefined, async () => {});
    expect(c.api.hasCode.value).toBe(true);
    await c.api.onSaveFavorite();
    expect(calls).toEqual(['flush', 'toast:success']);
    expect(favoriteWrites.add).toHaveBeenCalledWith({}, { tabId: 't1', name: 'Orders' });
    hotkey.emit({ tabId: 't1' });
    await vi.waitFor(() => expect(favoriteWrites.add).toHaveBeenCalledTimes(2));
    c.dispose();
  });

  it('saves nothing when the lane could not write the draft', async () => {
    favoriteWrites.add.mockClear();
    const { c, calls } = favoriteSetup(undefined, async () => {
      throw new Error('conflict');
    });
    await c.api.onSaveFavorite();
    expect(calls).toEqual(['flush', 'toast:error']);
    expect(favoriteWrites.add).not.toHaveBeenCalled();
    c.dispose();
  });

  it('updates nothing when the lane could not write the draft', async () => {
    favoriteWrites.sync.mockClear();
    const { c, calls } = favoriteSetup('fav-1', async () => {
      throw new Error('conflict');
    });
    await c.api.onUpdateFavorite();
    expect(calls).toEqual(['flush', 'toast:error']);
    expect(favoriteWrites.sync).not.toHaveBeenCalled();
    c.dispose();
  });

  it('refuses an empty draft; the key does nothing on a draft that is unavailable', async () => {
    favoriteWrites.add.mockClear();
    const empty = favoriteSetup(undefined, async () => {}, { text: '  ' });
    await empty.c.api.onSaveFavorite();
    expect(empty.calls).toEqual(['toast:error']);
    empty.c.dispose();
    const gone = favoriteSetup(undefined, async () => {}, { unavailable: true });
    // A save starts with the lane's flush, and the flush starts before the first await.
    gone.hotkey.emit({ tabId: 't1' });
    expect(gone.calls).toEqual([]);
    expect(favoriteWrites.add).not.toHaveBeenCalled();
    gone.c.dispose();
  });

  it('the key does nothing where the favorites are off, as in a Redis console', () => {
    favoriteWrites.add.mockClear();
    const off = favoriteSetup(undefined, async () => {}, { favorites: false });
    expect(off.c.api.toolbarVisible.value.favorites).toBe(false);
    off.hotkey.emit({ tabId: 't1' });
    expect(off.calls).toEqual([]);
    expect(favoriteWrites.add).not.toHaveBeenCalled();
    off.c.dispose();
  });

  it('a linked favorite counts in the toolbar width, as on a query tab', () => {
    const { c } = favoriteSetup('fav-1', async () => {});
    const linked = { ...PARTS, savedFavorite: true };
    // Wide to narrow: the fit has a dead band on the way back.
    c.api.setToolbarWidth(widthNeeded(linked, 'full'));
    expect(c.api.hideLabels.value).toBe(false);
    c.api.setToolbarWidth(widthNeeded(linked, 'full') - 1);
    expect(c.api.hideLabels.value).toBe(true);
    c.dispose();
  });

  it('updates and removes a linked favorite; the key updates it', async () => {
    favoriteWrites.sync.mockClear();
    const { c, hotkey } = favoriteSetup('fav-1', async () => {});
    await c.api.onUpdateFavorite();
    expect(favoriteWrites.sync).toHaveBeenCalledWith({}, { favoriteId: 'fav-1', tabId: 't1' });
    await c.api.onRemoveFavorite();
    expect(favoriteWrites.remove).toHaveBeenCalledWith({}, { id: 'fav-1' });
    hotkey.emit({ tabId: 't1' });
    await vi.waitFor(() => expect(favoriteWrites.sync).toHaveBeenCalledTimes(2));
    c.dispose();
  });
});

/** An assistant's draft that waits for the user's review, as on a query tab. */
describe("the draft's toolbar under review", () => {
  it('turns Run off with the hint and locks the target while the review waits', () => {
    const underReview = signal(false);
    const c = createTestController(
      defineController((ctx) =>
        createProviderToolbar(ctx, {
          phase: signal<RunPhase>('idle'),
          hasSelection: signal(false),
          request: signal({
            version: 1,
            providerId: 'postgresql',
            kind: 'sql',
            database: 'shop',
            schema: null,
            text: 'SELECT 1',
            parameters: []
          } as never),
          connections: signal([]),
          databases: signal([]),
          schemas: signal([]),
          underReview,
          tabId: 't1',
          favoriteId: signal<string | undefined>(undefined),
          title: signal('Draft')
        })
      ),
      {
        props: undefined as never,
        deps: {
          events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
          features: { isVisible: () => true }
        } as never
      }
    );
    const t = c.api;
    expect(t.isExecuteDisabled.value).toBe(false);
    expect(t.runTitle.value).toBe('Run the statement at the cursor');
    expect(t.targetLockReason.value).toBeUndefined();

    underReview.set(true);
    expect(t.isExecuteDisabled.value).toBe(true);
    expect(t.isExplainDisabled.value).toBe(true);
    expect(t.runTitle.value).toBe(UNDER_REVIEW_RUN_HINT);
    // Explain and Estimate plan say why they are off too.
    expect(t.explainTitle.value).toBe(UNDER_REVIEW_RUN_HINT);
    expect(t.targetLockReason.value).toBe(UNDER_REVIEW_TARGET_HINT);
    c.dispose();
  });
});

describe('a greyed Run and Explain say why (the same words as MongoDB)', () => {
  function reasons() {
    const phase = signal<RunPhase>('idle');
    const text = signal('select 1');
    const several = signal(false);
    const unavailable = signal(false);
    const underReview = signal(false);
    const c = createTestController(
      defineController((ctx) =>
        createProviderToolbar(ctx, {
          phase,
          hasSelection: signal(false),
          several,
          request: computed(() => ({ text: text.value })),
          connections: signal([]),
          databases: signal([]),
          schemas: signal([]),
          unavailable,
          underReview,
          providerId: signal<string | undefined>('postgresql'),
          tabId: 't1',
          favoriteId: signal<string | undefined>(undefined),
          title: signal('Draft')
        })
      ),
      {
        props: undefined as never,
        deps: {
          events: { saveFavoriteHotkey: createEmitter<{ tabId: string }>() },
          features: { isVisible: () => true }
        } as never
      }
    );
    return { t: c.api, c, phase, text, several, unavailable, underReview };
  }

  it('gives no reason while both buttons are on', () => {
    const { t, c } = reasons();
    expect(t.isExecuteDisabled.value).toBe(false);
    expect(t.isExplainDisabled.value).toBe(false);
    expect(t.runTitle.value).toBe('Run the statement at the cursor');
    expect(t.explainTitle.value).toBe(EXPLAIN_RUNS_TITLE);
    c.dispose();
  });

  it('says there is no code when the text is empty', () => {
    const { t, c, text } = reasons();
    text.set('   ');
    expect(t.isExecuteDisabled.value).toBe(true);
    expect(t.runTitle.value).toBe('The editor holds no code');
    expect(t.explainTitle.value).toBe('The editor holds no code');
    c.dispose();
  });

  it('says Run takes one selection when several ranges hold text', () => {
    const { t, c, several } = reasons();
    several.set(true);
    expect(t.isExecuteDisabled.value).toBe(true);
    expect(t.isExplainDisabled.value).toBe(true);
    expect(t.runTitle.value).toBe(SEVERAL_SELECTIONS_TEXT);
    expect(t.explainTitle.value).toBe(SEVERAL_SELECTIONS_TEXT);
    c.dispose();
  });

  it('says the connection is unavailable', () => {
    const { t, c, unavailable } = reasons();
    unavailable.set(true);
    expect(t.runTitle.value).toBe(UNAVAILABLE);
    expect(t.explainTitle.value).toBe(UNAVAILABLE);
    c.dispose();
  });

  it('turns Explain off with its reason while a run goes, and leaves Run alone', () => {
    const { t, c, phase } = reasons();
    phase.set('running');
    expect(t.isExplainDisabled.value).toBe(true);
    expect(t.explainTitle.value).toBe('The query is running. Wait until it ends.');
    expect(t.isExecuteDisabled.value).toBe(false);
    c.dispose();
  });

  it('never greys a button without a reason, in any state', () => {
    const { t, c, phase, text, several, unavailable, underReview } = reasons();
    for (const p of ['idle', 'running'] as const) {
      for (const empty of [false, true]) {
        for (const many of [false, true]) {
          for (const gone of [false, true]) {
            for (const review of [false, true]) {
              phase.set(p);
              text.set(empty ? '' : 'select 1');
              several.set(many);
              unavailable.set(gone);
              underReview.set(review);
              const runIsOff = t.isExecuteDisabled.value;
              const explainIsOff = t.isExplainDisabled.value;
              const idleTitles: string[] = [
                'Run the statement at the cursor',
                EXPLAIN_TITLE,
                EXPLAIN_RUNS_TITLE
              ];
              expect(idleTitles.includes(t.runTitle.value)).toBe(!runIsOff);
              expect(idleTitles.includes(t.explainTitle.value)).toBe(!explainIsOff);
            }
          }
        }
      }
    }
    c.dispose();
  });
});
