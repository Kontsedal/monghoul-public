import { useValue } from '@kontsedal/olas-react';
import { LazyRedisEditor } from '@renderer/editor/lazy';
import { ConflictBanner } from '@renderer/features/mongodbQuery/components/codeConflictBanner';
import { ReviewBanner } from '@renderer/features/mongodbQuery/reviewBanner';
import type { RedisConsoleApi } from '@renderer/features/redis/console/redisConsole.controller';
import type { RedisOutcome } from '@renderer/features/redis/console/redisConsole.result';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { formatChord } from '@renderer/keybindings/chord';
import { KeybindingContext } from '@renderer/keybindings/keybindingProvider';
import { fitEditorPanel } from '@renderer/workspace/tabs/editorFit';
import { useContext, useRef, useState } from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import { RedisConsoleResult } from './redisConsoleResult';

/**
 * A Redis console: the conflict
 * banner, the console's editor over the result area (`redisConsoleResult.tsx`), as a
 * SQL draft's tab. Its toolbar is MongoDB's query toolbar, mounted above the view
 * (`redisConsoleToolbar.tsx`). A tab fullscreen result fills the tab's overlay. Below 240 px the
 * tab shows what it is, its database and its last command, and keeps its measuring ref, so it can
 * widen back.
 */

/** The hint of an empty console's editor, with the user's Run key when there is one. */
export function consolePlaceholder(runKey: string | undefined): string {
  const example = 'Type a Redis command, such as SCAN 0 COUNT 100.';
  return runKey ? `${example} ${runKey} runs the command at the cursor.` : example;
}

/** Below this the console shows its summary. */
const FLOOR_PX = 240;

/** The summary's word for each outcome: words, never a code name. */
const STATE_WORDS: Record<RedisOutcome['kind'], string> = {
  never: 'not run',
  success: 'done',
  notSaved: 'not saved',
  unavailable: 'unavailable',
  error: 'error',
  timeout: 'timed out',
  interrupted: 'interrupted',
  refused: 'not run',
  connectionLost: 'connection lost',
  unknown: 'outcome unknown',
  notSent: 'not sent',
  cancelled: 'stopped'
};

export function RedisConsoleView({ api, title }: { api: RedisConsoleApi; title: string }) {
  const { width, containerRef } = useContainerWidth(FLOOR_PX);
  // The margin button names the user's Run key; a view with no keybindings has none.
  const runKey = useContext(KeybindingContext)?.getKeys('query.execute')[0];
  const runHint = runKey
    ? `Run this command (${formatChord(runKey)} runs the command at the cursor)`
    : 'Run this command';
  const conflict = useValue(api.conflict);
  const phase = useValue(api.phase);
  const outcome = useValue(api.outcome);
  const connectionId = useValue(api.connectionId);
  const editedFromReview = useValue(api.editedFromReview);
  const editorPanelRef = usePanelRef();
  const fitted = useRef(false);
  // The container a tab fullscreen result fills, as a SQL draft's.
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const isTabFullscreen = useValue(api.table.grid.fullscreen) === 'tab';

  if (width > 0 && width < FLOOR_PX) {
    const last = 'result' in outcome ? outcome.result.command : undefined;
    const state = phase !== 'idle' ? phase : STATE_WORDS[outcome.kind];
    return (
      <div
        ref={containerRef}
        className="h-full p-3 text-xs text-foreground-secondary"
        title={`${title}${last ? `, ${last}` : ''}, ${state}`}
        data-testid="redis-console-summary"
      >
        {title}
        {last ? `, ${last}` : ''}, {state}
      </div>
    );
  }
  return (
    <div
      ref={containerRef}
      className="h-full flex flex-col min-h-0 relative"
      data-testid="redis-console-tab"
    >
      <div
        ref={setOverlay}
        className={isTabFullscreen ? 'absolute inset-0 z-50 flex flex-col' : 'hidden'}
        style={isTabFullscreen ? { backgroundColor: 'var(--color-background)' } : undefined}
      />
      {/* An assistant's command under review: renders nothing unless an AI
          client waits on this console, or its request timed out. */}
      <ReviewBanner tabId={api.tabId} kind="redis-console" edited={editedFromReview} />
      {conflict && (
        <ConflictBanner
          text="This console was saved from elsewhere while you edited it."
          onTheirs={() => api.resolveConflict('theirs')}
          onMine={() => api.resolveConflict('mine')}
        />
      )}
      <Group orientation="vertical" style={{ flex: 1, minHeight: 0 }}>
        <Panel
          id="editor-panel"
          panelRef={editorPanelRef}
          defaultSize="40%"
          minSize="0%"
          maxSize="100%"
        >
          <div className="h-full min-h-0">
            <LazyRedisEditor
              tabId={api.tabId}
              connectionId={connectionId ?? ''}
              code={api.text.peek()}
              onChange={api.setText}
              suggestions={api.suggestions}
              onRunRange={api.runRange}
              runHint={runHint}
              placeholder={consolePlaceholder(runKey ? formatChord(runKey) : undefined)}
              onContentHeight={(contentPx, lineHeightPx) => {
                // The editor fits its text once, as a SQL draft's does with no dragged height.
                if (fitted.current) return;
                fitted.current = true;
                fitEditorPanel(editorPanelRef.current, contentPx, lineHeightPx);
              }}
            />
          </div>
        </Panel>
        {/* No separator while the result fills the tab, as on a SQL draft. */}
        {!isTabFullscreen && (
          <Separator
            className="bg-border hover:bg-primary transition-colors"
            style={{ height: '4px', cursor: 'row-resize' }}
          />
        )}
        <Panel id="result-panel" minSize="0%" maxSize="100%">
          <RedisConsoleResult
            api={api}
            title={title}
            tabFullscreenTarget={isTabFullscreen ? overlay : null}
          />
        </Panel>
      </Group>
    </div>
  );
}
