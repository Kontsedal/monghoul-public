/**
 * The Redis key browser of one tab: the parts it composes.
 * `redisTab.controller.ts` attaches it to a readable `keys` tab.
 *
 * - **The filter bar** is `redisBrowser.filterBar.ts`: the pattern, the type, the list mode and the
 *   separator, with their checks and their save.
 * - **The scan** runs in `redisBrowser.scanRun.ts`: one action at a time, Stop, Retry, and the
 *   end of the action at a new scan, an edit or the close. A new tab from Browse keys runs one
 *   action; a restore runs none.
 * - **The key list** is `redisBrowser.keyList.ts`: the rows, the filter of loaded keys and the
 *   cursor. A key action changes the loaded keys through `redisBrowser.listPort.ts`.
 * - **The state** is this window's: keys, the cursor and the list's cursor are never saved; the
 *   filter bar is, through `redisTabs.updateKeys`, at each new scan.
 * - **The profile.** An edit's revision drops the keys ("The connection changed"); a profile that
 *   saves no password asks once, then the action runs again.
 * - **Grouped**: the keys under the prefixes of the separator, the profile's or
 *   the tab's; the open groups are this window's. A profile with no separator offers the list.
 * - **Facts**: the type and the TTL of the rows in view, read by
 *   `redisBrowser.facts.ts`; a new scan, F5 or an edit reads them again.
 * - **The inspector and the key's actions**: `redisBrowser.inspector.ts` and
 *   `redisBrowser.menu.ts`. Go to key reads one key by its display text and never scans;
 *   the filter of loaded keys is this window's and reads nothing.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { stagesEdits } from '@renderer/workspace/providers/stageEdits';
import { redisTextBytes } from '@shared/providers/redis/redisBytesText';
import { createRedisBrowserEdit } from '../inspector/redisBrowser.edit';
import { createRedisInspector } from '../inspector/redisBrowser.inspector';
import { createRedisStreamTables } from '../redisStreamTables';
import { createFactsLoader } from './redisBrowser.facts';
import { createRedisFilterBar } from './redisBrowser.filterBar';
import { createRedisKeyList } from './redisBrowser.keyList';
import { createRedisListPort } from './redisBrowser.listPort';
import { createRedisKeyActions } from './redisBrowser.menu';
import { createRedisPasswordAsk } from './redisBrowser.passwordAsk';
import { IDLE_SCAN, type RedisScanLine, type RedisScanState } from './redisBrowser.scan';
import { createRedisScanRun } from './redisBrowser.scanRun';
import { createRedisKeySelection } from './redisBrowser.selection';
import type { RedisBrowserApi, RedisBrowserProps } from './redisBrowser.types';
import { subscribeRedisIntents, takeRedisIntent } from './redisBrowserIntents';

export type { RedisBrowserApi, RedisBrowserProps } from './redisBrowser.types';

export const redisBrowserController = defineController(
  (ctx, props: RedisBrowserProps): RedisBrowserApi => {
    const { tabId, connectionId, database } = props;
    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const profile = computed(() => summaries.data.value?.find((row) => row.id === connectionId));

    const scan = signal<RedisScanState>(IDLE_SCAN);
    const cursorId = signal<string | null>(null);
    const view = createQuery(ctx, sqlProfileViewQuery, { key: () => [connectionId] });
    const filterBar = createRedisFilterBar(ctx, {
      tabId,
      connectionId,
      database,
      keys: props.keys,
      profile: view.data,
      scanned: () => scanRun.scanned(),
      closeGroups: () => keyList.closeGroups()
    });
    const { listMode, separator } = filterBar;
    // A profile that saves no password asks once, then reads again.
    const { askPassword, withPassword } = createRedisPasswordAsk(ctx, () =>
      summaries.data.peek()?.find((one) => one.id === connectionId)
    );
    // The selection of the bulk actions; its rows are `items`, made below.
    const selection = createRedisKeySelection(() => items);
    const facts = createFactsLoader({
      read: (keys) =>
        withPassword(
          async () =>
            (
              await ctx.deps.trpc.providerCatalog.redisKeyFacts.mutate({
                connectionId,
                database,
                keys,
                sizes: false
              })
            ).facts
        )
    });
    ctx.onDispose(() => facts.dispose());
    let shownKeys: readonly string[] = [];
    // The inspector reads a key's facts and its value in one call.
    const inspector = createRedisInspector(ctx, {
      read: (request, abort) =>
        withPassword(() =>
          ctx.deps.trpc.redisInspector.read.mutate(
            { connectionId, database, ...request },
            { signal: abort }
          )
        ),
      onFact: (fact) => facts.put(fact)
    });
    // The draft of the key on view, its guard and its facts.
    const browserEdit = createRedisBrowserEdit(ctx, {
      tabId,
      connectionId,
      database,
      inspector,
      // The profile's Stage edits setting; a view not read yet stages.
      stages: computed(() => stagesEdits(view.data.value)),
      withPassword,
      inspect: (key) => guarded('Opening another key', () => inspector.inspect(key)),
      open: (key, before) =>
        void guarded('Opening another key', () => {
          before();
          inspector.inspect(key);
        }),
      cursorTo: (key) => keyList.cursorToKey(key),
      // The list port is made below, with the scan's state (`redisBrowser.listPort.ts`).
      list: {
        add: (key, type) => listPort.add(key, type),
        remove: (key) => {
          listPort.remove(key);
          selection.remove([key]);
        },
        move: (from, to, type) => {
          listPort.move(from, to, type);
          selection.remove([from]);
        }
      },
      bulkList: {
        selected: () => selection.shown.peek(),
        pattern: filterBar.unsent,
        scanned: () => scanRun.scanned(),
        removeKeys: (keys) => {
          listPort.removeMany(keys);
          selection.remove(keys);
        },
        refreshFacts: (keys) => facts.refresh(keys),
        rescan: () => startScan()
      }
    });
    /**
     * Runs `then` once the draft is applied, discarded or empty. True when it ran, false
     * on a no at the guard.
     */
    const guarded = (action: string, then: () => void): Promise<boolean> => {
      if (browserEdit.edit.count.peek() === 0) {
        then();
        return Promise.resolve(true);
      }
      return browserEdit.guard(action).then((go) => {
        if (go) then();
        return go;
      });
    };
    const { inspectorGroups, inspectorConsumers } = createRedisStreamTables(ctx, {
      tabId,
      state: inspector.state
    });
    // The table of the value, with the row edits in its menus.
    const { inspectorTable, rowEdit } = browserEdit;
    const keyActions = createRedisKeyActions(ctx, { connectionId, database });
    const goToError = signal<string | null>(null);
    const keyList = createRedisKeyList(ctx, {
      scan,
      listMode,
      separator,
      cursorId,
      selection,
      runLink
    });
    const { items } = keyList;

    /** The loaded keys, beside the state, so a page costs its own keys. */
    const seen = new Set<string>();
    const listPort = createRedisListPort({
      scan,
      seen,
      cursorId,
      items: () => items.peek(),
      filters: () => scanRun.scanned(),
      newEpoch: () => keyList.newEpoch()
    });
    /** The list's own state of the loaded keys goes with them. */
    const forgetKeys = (): void => {
      selection.clear();
      cursorId.set(null);
      keyList.forget();
      facts.clear();
    };
    const scanRun = createRedisScanRun(ctx, {
      scan,
      seen,
      scanned: { pattern: props.keys?.pattern ?? '*', type: props.keys?.typeFilter ?? '' },
      read: (request, abort) =>
        ctx.deps.trpc.providerCatalog.redisScan.mutate(
          { connectionId, database, ...request },
          { signal: abort }
        ),
      stopAction: (scanId) =>
        void ctx.deps.trpc.providerCatalog.redisScanStop.mutate({ scanId }).catch(() => {}),
      askPassword,
      list: listPort,
      onNewScan: () => {
        forgetKeys();
        keyList.closeGroups();
        // A draft keeps its key on view: a scan renews the list only.
        if (browserEdit.edit.count.peek() === 0) inspector.clear();
        filterBar.save();
      },
      onMorePage: (before) => keyList.cursorToNewKey(before),
      rescan: () => startScan()
    });

    function startScan(): void {
      if (!filterBar.check()) return;
      scanRun.start({ pattern: filterBar.pattern.peek(), type: filterBar.typeFilter.peek() });
    }

    // An edit of the profile drops the keys; nothing scans by itself.
    let revision: number | undefined;
    ctx.effect(() => {
      const next = profile.value?.configRevision;
      if (next === undefined) return;
      const before = revision;
      revision = next;
      if (before === undefined || before === next) return;
      scanRun.drop();
      forgetKeys();
      browserEdit.loadWrite();
      // A draft stays on view as stale, so its changes can be copied.
      if (browserEdit.edit.count.peek() > 0) browserEdit.edit.noteRefresh();
      else inspector.clear();
    });

    // A new tab from Browse keys scans once; a pin's open reads its key only.
    const takeIntent = () => {
      const intent = takeRedisIntent(tabId);
      if (intent?.kind === 'scan') startScan();
      else if (intent?.kind === 'goTo') {
        const key = intent.key;
        void guarded('Opening another key', () => inspector.inspect(key));
      }
    };
    takeIntent();
    ctx.onDispose(subscribeRedisIntents(takeIntent));

    function runLink(link: RedisScanLine['link']): void {
      if (link === 'stop') scanRun.stop();
      else if (link === 'more') scanRun.more();
      else if (link === 'scan') startScan();
      else if (link === 'retry') scanRun.retry();
    }

    return {
      tabId,
      connectionId,
      database,
      pattern: filterBar.pattern,
      typeFilter: filterBar.typeFilter,
      patternError: filterBar.patternError,
      typeError: filterBar.typeError,
      scan,
      line: keyList.line,
      items,
      listMode,
      separator,
      openGroups: keyList.openGroups,
      facts: facts.facts,
      cursorId,
      color: computed(() => profile.value?.color ?? undefined),
      profileName: computed(() => profile.value?.name ?? ''),
      missing: computed(() => summaries.data.value !== undefined && profile.value === undefined),
      setPattern: filterBar.setPattern,
      setTypeFilter: filterBar.setTypeFilter,
      exportKeys: filterBar.exportKeys,
      startScan,
      scanMore: () => scanRun.more(),
      stop: () => scanRun.stop(),
      runLine: () => runLink(keyList.line.peek().link),
      textOf: keyList.textOf,
      moveCursor: keyList.moveCursor,
      setCursor(id) {
        cursorId.set(id);
      },
      setListMode: filterBar.setListMode,
      setSeparator: filterBar.setSeparator,
      toggleGroup: keyList.toggle,
      showKeys(keys) {
        shownKeys = keys;
        facts.want(keys);
      },
      refreshFacts() {
        facts.refresh(shownKeys);
      },
      inspector: inspector.state,
      inspectorCanLoadMore: inspector.canLoadMore,
      readCount: inspector.readCount,
      moreCount: inspector.moreCount,
      inspectorString: inspector.stringValue,
      inspectorTable,
      inspectorGroups,
      inspectorConsumers,
      inspectorJson: inspector.jsonView,
      readInspectorPath: (path) => inspector.readPath(path),
      inspectorTab: inspector.valueTab,
      setInspectorTab: (tab) => inspector.setValueTab(tab),
      readOnly: computed(() => {
        const record = view.data.value;
        return record?.providerId === 'redis' && record.availability === 'available'
          ? record.config.accessMode === 'read-only'
          : false;
      }),
      filterText: keyList.filterText,
      goToError,
      keyActions,
      selection,
      selectKey(id, mode) {
        // Shift with no selection starts the range at the cursor, as Shift with an arrow does.
        if (mode === 'range' && selection.selected.peek().size === 0) {
          selection.extend(cursorId.peek(), id);
          cursorId.set(id);
          return;
        }
        if (selection.selectRow(id, mode)) cursorId.set(id);
      },
      select(id) {
        cursorId.set(id);
        const item = items.peek().find((one) => one.id === id);
        if (item?.kind === 'key') {
          selection.select(item.base64, 'only');
          // The key on view with a draft stays as it is: a second read would make it stale.
          const same = item.base64 === inspector.state.peek()?.base64;
          if (same && browserEdit.edit.count.peek() > 0) return;
          void guarded('Opening another key', () => inspector.inspect(item.base64));
        } else if (item?.kind === 'group') keyList.toggle(item.id);
      },
      goToKey(text) {
        // An empty field reads nothing; the empty key is reached from its row.
        if (text === '') {
          goToError.set(null);
          return;
        }
        const bytes = redisTextBytes(text);
        if (!(bytes instanceof Uint8Array)) {
          goToError.set(bytes.error);
          return;
        }
        goToError.set(null);
        const base64 = btoa(String.fromCharCode(...bytes));
        // A shown key's row gets the cursor; the list itself never changes. A row
        // a closed group or the filter hides keeps the cursor where it is.
        keyList.cursorToKey(base64);
        void guarded('Opening another key', () => inspector.inspect(base64, { goTo: true }));
      },
      setFilter: keyList.setFilter,
      refreshInspector() {
        // A read with changes pending makes their baseline old, until the read
        // shows the staged parts as they were.
        browserEdit.edit.noteRefresh({ recheck: true });
        inspector.refresh();
      },
      closeInspector: () => void guarded('Closing the key', () => inspector.clear()),
      edit: browserEdit.edit,
      direct: browserEdit.direct,
      editRefusal: browserEdit.refusal,
      keyWrites: browserEdit.keyWrites,
      keyRequests: browserEdit.keyRequests,
      bulk: browserEdit.bulk,
      write: browserEdit.write,
      rowEdit,
      loadMoreInspector: () => inspector.loadMore(),
      stopInspector: () => inspector.stop()
    };
  }
);
