import { useValue } from '@kontsedal/olas-react';
import { LazySqlEditor } from '@renderer/editor/lazy';
import { UNDER_REVIEW_RUN_HINT } from '@renderer/features/aiActivity/reviewedTabs';
import { ConflictBanner } from '@renderer/features/mongodbQuery/components/codeConflictBanner';
import {
  ConnectionUnavailableBar,
  UNAVAILABLE_TEXT as UNAVAILABLE_TEXT_BAR
} from '@renderer/features/mongodbQuery/components/connectionUnavailableBanner';
import { ReviewBanner } from '@renderer/features/mongodbQuery/reviewBanner';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { formatChord } from '@renderer/keybindings/chord';
import { KeybindingContext } from '@renderer/keybindings/keybindingProvider';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { Button } from '@renderer/primitives/form/button';
import { fitEditorPanel } from '@renderer/workspace/tabs/editorFit';
import type { ProviderTabUnavailable } from '@shared/providers/providerTab';
import { useContext, useEffect, useRef, useState } from 'react';
import { Group, Panel, Separator, useGroupRef, usePanelRef } from 'react-resizable-panels';
import { ParameterBar } from './parameters/parameterBar';
import { ProviderResultArea } from './resultArea/providerResultArea';
import { useAutoRunOnOpen } from './useAutoRunOnOpen';

/**
 * A PostgreSQL draft: the review banner of an assistant's request, the conflict banner when
 * another window saved first, and the SQL editor over the result area. Its toolbar is MongoDB's
 * query toolbar, mounted above the view (`providerToolbar.tsx`).
 */

const UNAVAILABLE_TEXT: Record<ProviderTabUnavailable, string> = {
  version: 'A newer version of Monghoul saved this query, so it cannot be edited here.',
  provider: 'This query belongs to a database type this version does not open.',
  request: 'The saved target of this query cannot be read, so it cannot be edited here.'
};

export function ProviderQueryTab({ tabId, isActive }: { tabId: string; isActive?: boolean }) {
  const api = useTabMember<ProviderQueryApi>(tabId);
  if (api === null) return null;
  return <ProviderQueryBound api={api} isActive={isActive} />;
}

/** Split out so the hooks below are never called conditionally. */
function ProviderQueryBound({ api, isActive }: { api: ProviderQueryApi; isActive?: boolean }) {
  // The margin button names the user's Run key; a view with no keybindings has none.
  const runKey = useContext(KeybindingContext)?.getKeys('query.execute')[0];
  // While an assistant's query waits for review, the margin buttons say to approve it.
  const underReview = useValue(api.underReview);
  const runHint = underReview
    ? UNDER_REVIEW_RUN_HINT
    : runKey
      ? `Run this statement (${formatChord(runKey)} runs the statement at the cursor)`
      : 'Run this statement';
  useEffect(() => {
    if (isActive) api.setActive(true);
  }, [api, isActive]);
  const record = useValue(api.record);
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);
  const conflict = useValue(api.conflict);
  const gone = useValue(api.connectionGone);
  const connections = useValue(api.connections);
  // The container a tab fullscreen result fills, as a query tab's.
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const isTabFullscreen = useValue(api.grid.fullscreen) === 'tab';
  // The editor height a user dragged to, kept with the tab as a query tab's `editorSplitSize`;
  // without one the editor fits its code.
  const dragged = useValue(api.grid.layout.editorSplitSize);
  const groupRef = useGroupRef();
  const editorPanelRef = usePanelRef();
  const contentRef = useRef<{ contentPx: number; lineHeightPx: number } | null>(null);
  const fit = () => {
    const content = contentRef.current;
    if (content && dragged === undefined) {
      fitEditorPanel(editorPanelRef.current, content.contentPx, content.lineHeightPx);
    }
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  // Back from tab fullscreen, or a height another window saved: the dragged height again, else
  // the fit, as on a query tab (`queryTab.view.tsx`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `groupRef.current` is a ref read at effect time, and `fitRef` reads the latest fit; the two real inputs are listed.
  useEffect(() => {
    if (!groupRef.current || isTabFullscreen) return;
    if (dragged !== undefined) {
      groupRef.current.setLayout({ 'editor-panel': dragged, 'result-panel': 100 - dragged });
    } else {
      fitRef.current();
    }
  }, [isTabFullscreen, dragged]);

  // The run on open of a tab this window just opened.
  useAutoRunOnOpen(record, isActive, api.autoRun);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center bg-background-secondary">
        <Loader size="small" />
      </div>
    );
  }
  if (isError || !record) {
    return (
      <div className="h-full p-4 bg-background-secondary">
        <AlertBox variant="error" title="Couldn't load this query">
          The tab's contents could not be read. Closing and reopening it will try again.
        </AlertBox>
      </div>
    );
  }
  if (record.unavailable) {
    return (
      <ReadOnlyDraft
        note={UNAVAILABLE_TEXT[record.unavailable]}
        text={record.request.text}
        onCopy={api.copyQuery}
      />
    );
  }

  return (
    <div className="h-full flex flex-col min-h-0 relative" data-testid="provider-query-tab">
      {/* Portal target for tab fullscreen (`queryTab.view.tsx` has the same one). */}
      <div
        ref={setOverlay}
        className={isTabFullscreen ? 'absolute inset-0 z-50 flex flex-col' : 'hidden'}
        style={isTabFullscreen ? { backgroundColor: 'var(--color-background)' } : undefined}
      />
      {/* MongoDB's review banner: renders nothing unless an AI client
          waits on this draft, or its request timed out. */}
      <ReviewBanner tabId={record.id} />
      {conflict && <ConflictBanner onTheirs={api.reloadSaved} onMine={api.useMine} />}
      {/* A deleted connection keeps the draft editable and offers a move, as on a query tab. */}
      {gone && (
        <ConnectionUnavailableBar
          text={UNAVAILABLE_TEXT_BAR}
          options={connections}
          onSelect={api.setConnection}
          onCopy={api.copyQuery}
        />
      )}
      {/* The query parameters' values: only while the text uses one. */}
      <ParameterBar api={api} />
      <Group
        orientation="vertical"
        style={{ flex: 1, minHeight: 0 }}
        groupRef={groupRef}
        // Only a drag is the user's height: the fit and a fullscreen restore are not saved.
        onLayoutChanged={(layout, meta) => {
          const size = layout['editor-panel'];
          if (meta.isUserInteraction && size !== undefined) {
            api.grid.layout.setEditorSplitSize(size);
          }
        }}
      >
        <Panel
          id="editor-panel"
          panelRef={editorPanelRef}
          defaultSize={dragged !== undefined ? `${dragged}%` : '45%'}
          minSize="0%"
          maxSize="100%"
        >
          <div className="h-full min-h-0">
            <LazySqlEditor
              tabId={record.id}
              providerId={record.providerId}
              connectionId={record.connectionId}
              code={api.initialText()}
              onChange={api.onTextChange}
              onRunRange={api.runRange}
              runHint={runHint}
              onFormatError={api.onFormatError}
              onContentHeight={(contentPx, lineHeightPx) => {
                contentRef.current = { contentPx, lineHeightPx };
                fitRef.current();
              }}
            />
          </div>
        </Panel>
        {/* The query tab's separator classes (`queryTab.view.tsx`); none while the result fills
            the tab, as there. */}
        {!isTabFullscreen && (
          <Separator
            className="bg-border hover:bg-primary transition-colors"
            style={{ height: '4px', cursor: 'row-resize' }}
          />
        )}
        <Panel id="result-panel" minSize="0%" maxSize="100%">
          <ProviderResultArea api={api} tabFullscreenTarget={isTabFullscreen ? overlay : null} />
        </Panel>
      </Group>
    </div>
  );
}

/** An unavailable draft, or one whose connection is gone: the text to read and copy. */
function ReadOnlyDraft({ note, text, onCopy }: { note: string; text: string; onCopy(): void }) {
  return (
    <div className="h-full flex flex-col gap-2 p-3 bg-background-secondary min-h-0">
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 min-w-0 text-xs text-foreground-secondary">{note}</p>
        <Button className="ml-auto" variant="secondary" size="sm" onClick={onCopy}>
          Copy query
        </Button>
      </div>
      <pre
        className="m-0 flex-1 min-h-0 overflow-auto rounded border border-[var(--color-border)] p-2 text-xs whitespace-pre-wrap break-words"
        data-testid="read-only-draft"
      >
        {text}
      </pre>
    </div>
  );
}

export default ProviderQueryTab;
