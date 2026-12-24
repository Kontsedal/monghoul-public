/**
 * The Redis key browser: the filter bar over the key list and
 * the inspector. Go to key's row opens under the bar from its button or Ctrl+G. New Key's form
 * takes the inspector's pane, so the list stays in view while the user types the key.
 *
 * Under 720 px the tab shows one pane: the list, or the details of a key with a Keys button that
 * goes back. Two panes at that width leave a value too narrow to read. Under 240 px the tab shows
 * what it is, `db0, 1,234 keys loaded`, with the measuring ref kept on it so the panel
 * can widen back out. A profile that is gone shows so and scans nothing.
 */

import type { RedisBrowserApi } from '@renderer/features/redis/browser/redisBrowser.controller';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { ResizablePanelHandle } from '@renderer/primitives/layout/resizablePanel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MdChevronLeft } from 'react-icons/md';
import { Group, Panel } from 'react-resizable-panels';
import { RedisKeyInspector } from '../inspector/redisKeyInspector';
import { RedisBulkBar } from '../keyActions/redisBulkBar';
import { RedisNewKeyForm } from '../keyActions/redisNewKeyForm';
import { useRedisBrowserBridge } from './redisBrowser.bridge';
import { RedisFilterBar, RedisFindBar, RedisListHead } from './redisFilterBar';
import { RedisKeyList } from './redisKeyList.view';

/** Below this the tab shows one pane; below the floor the tab shows its summary. */
const ONE_PANE_PX = 720;
const FLOOR_PX = 240;

/**
 * The split of the list and the inspector. The inspector takes the larger part, because
 * a key's row uses a quarter of the list's width and its value needs the room. No split is saved.
 */
export const INSPECTOR_SPLIT = {
  listMin: '25%',
  inspectorDefault: '55%',
  inspectorMin: '20%',
  inspectorMax: '75%'
} as const;

export function RedisBrowserView({
  api,
  isActive = true
}: {
  api: RedisBrowserApi;
  /** The tab shows. */
  isActive?: boolean;
}) {
  const c = useRedisBrowserBridge(api);
  const { width, isSmall, containerRef } = useContainerWidth(ONE_PANE_PX);
  const root = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback(
    (node: HTMLDivElement | null) => {
      root.current = node;
      containerRef(node);
    },
    [containerRef]
  );
  const [newKey, setNewKey] = useState(false);
  const [goTo, setGoTo] = useState(false);
  /** The one pane of a narrow tab: the details, or the list. */
  const [details, setDetails] = useState(false);
  // Ctrl+G or Cmd+G opens Go to key while the tab shows, as the button's title says.
  useEffect(() => {
    if (!isActive) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'g') {
        event.preventDefault();
        setGoTo(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isActive]);
  // A key that opens, or opens again, takes the one pane of a narrow tab.
  const openKey = c.inspector?.base64;
  const { readCount } = c;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `readCount` is the trigger. A click on the key that is open already starts a read and changes no key, and the pane must still turn to it.
  useEffect(() => {
    if (openKey !== undefined) setDetails(true);
  }, [openKey, readCount]);
  const focusOf = (testId: string) =>
    root.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus();
  /** Closes Go to key, and its button takes the focus back. */
  const closeGoTo = () => {
    setGoTo(false);
    focusOf('redis-goto-button');
  };
  if (c.missing) {
    return (
      <div className="p-4">
        <AlertBox variant="warning" title="The connection was deleted">
          Close this tab.
        </AlertBox>
      </div>
    );
  }
  if (width > 0 && width < FLOOR_PX) {
    return (
      <div
        ref={containerRef}
        className="h-full p-3 text-xs text-foreground-secondary"
        title={c.line.text}
      >
        db{c.database}, {c.loadedCount.toLocaleString('en-US')} keys loaded
      </div>
    );
  }
  const creating = newKey && c.write === 'allowed';
  const list = (
    <div className="flex flex-col h-full min-h-0">
      <RedisListHead c={c} />
      <RedisBulkBar c={c} />
      <RedisKeyList c={c} onOpenKey={() => setDetails(true)} />
    </div>
  );
  const pane = creating ? (
    <RedisNewKeyForm c={c} onClose={() => setNewKey(false)} />
  ) : (
    <RedisKeyInspector c={c} isActive={isActive} />
  );
  return (
    <div ref={setRoot} className="flex flex-col h-full min-h-0" data-testid="redis-key-browser">
      <RedisFilterBar
        c={c}
        onNewKey={() => setNewKey((open) => !open)}
        goTo={{ open: goTo, onToggle: () => (goTo ? closeGoTo() : setGoTo(true)) }}
      />
      {goTo ? <RedisFindBar c={c} onClose={closeGoTo} /> : null}
      {isSmall ? (
        creating || (details && c.inspector) ? (
          <div className="flex flex-col flex-1 min-h-0" data-testid="redis-one-pane">
            <div className="flex items-center gap-2 px-2 py-1 border-b border-border min-w-0">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  setNewKey(false);
                  setDetails(false);
                }}
                title="Back to the key list"
                data-testid="redis-back-to-keys"
              >
                <MdChevronLeft size={14} aria-hidden="true" />
                Keys
              </Button>
              <span
                className="text-11 text-foreground-tertiary truncate min-w-0"
                title={c.line.text}
              >
                {c.line.text}
              </span>
            </div>
            <div className="flex-1 min-h-0 overflow-auto">{pane}</div>
          </div>
        ) : (
          <div className="flex-1 min-h-0">{list}</div>
        )
      ) : (
        <Group orientation="horizontal" className="flex-1 min-h-0">
          <Panel id="redis-keys" minSize={INSPECTOR_SPLIT.listMin}>
            {list}
          </Panel>
          <ResizablePanelHandle direction="horizontal" />
          <Panel
            id="redis-inspector"
            defaultSize={INSPECTOR_SPLIT.inspectorDefault}
            minSize={INSPECTOR_SPLIT.inspectorMin}
            maxSize={INSPECTOR_SPLIT.inspectorMax}
          >
            {pane}
          </Panel>
        </Group>
      )}
    </div>
  );
}
