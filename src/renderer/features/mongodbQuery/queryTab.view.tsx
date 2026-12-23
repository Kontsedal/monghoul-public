// `getEditorCode` comes from the module, and `Editor` from `editor/lazy` — NEITHER through the
// `@renderer/editor` barrel. The barrel re-exports every editor, so one import of it put monaco
// (4339 KB) + the injected-types blob (1691 KB) into this chunk, and this chunk also holds the
// ResultViewer: a table of documents could not paint until all of it had arrived. `DbSchema` is
// type-only and erased, so it may still come off the barrel. See `editor/lazy.tsx`.
import { getEditorCode } from '@renderer/editor/codeStore';
import { LazyEditor } from '@renderer/editor/lazy';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { QueryTabController } from '@renderer/features/mongodbQuery/queryTab.types';
import { Loader } from '@renderer/primitives/feedback/loader';
import { ResultViewer } from '@renderer/results';
import { fitEditorPanel } from '@renderer/workspace/tabs/editorFit';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { memo, useEffect, useRef } from 'react';
import { MdCode } from 'react-icons/md';
import { Group, Panel, Separator, useGroupRef, usePanelRef } from 'react-resizable-panels';
import { AggregationBuilder } from './aggregationBuilder';
import { CodeConflictBanner } from './components/codeConflictBanner';
import { ConnectionUnavailableBanner } from './components/connectionUnavailableBanner';
import { SchemaStrip } from './components/schemaStrip';
import { UnavailablePayload } from './components/unavailablePayload';
import { ReviewBanner } from './reviewBanner';

// Stable wrapper component to prevent Editor from remounting
const EditorWrapper = memo(
  ({
    tabId,
    code,
    dbSchemas,
    relationshipHints,
    onChange,
    onCollectionsDetected,
    onContentHeight
  }: {
    tabId: string;
    code: string;
    dbSchemas: DbSchema[];
    relationshipHints: readonly RelationshipHint[];
    onChange: (code: string) => void;
    onCollectionsDetected?: (names: string[]) => void;
    onContentHeight?: (contentPx: number, lineHeightPx: number) => void;
  }) => (
    <LazyEditor
      key={tabId}
      tabId={tabId}
      code={code}
      dbSchemas={dbSchemas}
      relationshipHints={relationshipHints}
      onChange={onChange}
      onCollectionsDetected={onCollectionsDetected}
      {...(onContentHeight ? { onContentHeight } : {})}
    />
  ),
  (prevProps, nextProps) => {
    return (
      prevProps.tabId === nextProps.tabId &&
      prevProps.dbSchemas === nextProps.dbSchemas &&
      prevProps.relationshipHints === nextProps.relationshipHints
    );
  }
);

EditorWrapper.displayName = 'EditorWrapper';

export const QueryTabView = memo(function QueryTabView({
  controller,
  tabId
}: {
  controller: QueryTabController;
  tabId: string;
}) {
  const {
    isLoading,
    isError,
    queryTab,
    code,
    editorMode,
    aggregationBuilderApi,
    onCodeChange,
    onCopyQuery,
    onCollectionsDetected,
    dbSchemas,
    relationshipHints,
    schemaBanner,
    resultFullscreen,
    isResultSmall,
    isTooNarrowForContent,
    executorRef,
    overlayEl,
    overlayRef,
    savedSplitSize,
    onLayoutChange,
    resultViewer
  } = controller;

  // Panel layout refs (DOM-bound)
  const groupRef = useGroupRef();
  const editorPanelRef = usePanelRef();

  // A height the user dragged to. A saved split is always a drag (the stage
  // `ed04-auto-saved-splits` removed the defaults old mounts saved); without one the editor fits
  // its code.
  const userSplit = savedSplitSize ?? null;
  // The editor's content height after its first layout, and the fit of it.
  const contentRef = useRef<{ contentPx: number; lineHeightPx: number } | null>(null);
  const fitRef = useRef<() => void>(() => {});
  fitRef.current = () => {
    const content = contentRef.current;
    if (!content || userSplit != null || editorMode !== 'code') return;
    fitEditorPanel(editorPanelRef.current, content.contentPx, content.lineHeightPx);
  };
  const onContentHeightRef = useRef((contentPx: number, lineHeightPx: number) => {
    contentRef.current = { contentPx, lineHeightPx };
    fitRef.current();
  });

  // Restore the user's split, or fit the code again, when leaving fullscreen
  // biome-ignore lint/correctness/useExhaustiveDependencies: `groupRef.current` is a ref read at effect time — React does not track ref mutation, so listing it would claim a re-run that cannot happen. The two real inputs (`resultFullscreen`, `userSplit`) are both listed.
  useEffect(() => {
    if (!groupRef.current || resultFullscreen === 'tab') return;
    if (userSplit != null) {
      groupRef.current.setLayout({
        'editor-panel': userSplit,
        'result-panel': 100 - userSplit
      });
    } else {
      fitRef.current();
    }
  }, [resultFullscreen, userSplit]);

  /**
   * The editor's share of a never-resized tab, since a query is usually one line: 35% for code, 55%
   * for the builder's stage cards. `savedSplitSize` wins whenever set, so a dragged separator stays
   * put.
   */
  const editorDefault =
    userSplit != null ? `${userSplit}%` : editorMode === 'builder' ? '55%' : '35%';
  const isTabFullscreen = resultFullscreen === 'tab';
  const connectionId = queryTab?.connectionId;
  const dbName = queryTab?.dbName;

  if (isLoading) {
    return (
      <div ref={executorRef} style={{ height: '100%' }}>
        <div className="flex items-center justify-center h-full">
          <Loader size="small" />
        </div>
      </div>
    );
  }

  if (isError || !queryTab) {
    return (
      <div ref={executorRef} style={{ height: '100%' }}>
        <div
          className="flex items-center justify-center h-full"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          Tab not found
        </div>
      </div>
    );
  }

  // A tab a newer version saved: the notice and the code, no editor.
  if (queryTab.payloadUnavailable) {
    return (
      <div ref={executorRef} style={{ height: '100%' }}>
        <UnavailablePayload code={queryTab.code} onCopy={onCopyQuery} />
      </div>
    );
  }

  /*
   * Too narrow to render anything useful, so it renders what it IS instead.
   *
   * The sidebar does the same below 120px: squeezing does not degrade this content, it destroys
   * it. The editor reads one token per line and the result grid gives its key column the whole
   * panel. A collection name and a row count stay legible at that width.
   *
   * `executorRef` STAYS ATTACHED. Drop it here and the container stops
   * being measured the moment this branch renders, `executorWidth` never updates again, and the
   * panel can never widen its way back out.
   */
  if (isTooNarrowForContent) {
    const documents = queryTab.result?.value;
    const rowCount = Array.isArray(documents) ? documents.length : null;
    const collection = queryTab.result?.collectionName;

    return (
      <div
        ref={executorRef}
        style={{ height: '100%' }}
        className="flex flex-col items-center justify-center gap-1.5 px-1 text-center"
        data-testid="query-tab-too-narrow"
      >
        <MdCode size={16} style={{ color: 'var(--color-foreground-tertiary)' }} aria-hidden />
        {collection !== undefined && (
          <span
            className="text-10 font-mono break-all"
            title={collection}
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {collection}
          </span>
        )}
        {rowCount !== null && (
          <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
            {rowCount} {rowCount === 1 ? 'result' : 'results'}
          </span>
        )}
      </div>
    );
  }

  return (
    // `flex column` rather than a bare block, so the review banner can sit above the split as a
    // `shrink-0` strip and the Group take the rest. `minHeight: 0` on the Group is what keeps a
    // flex child from refusing to shrink below its content — without it the split panels grow
    // past the tab and the result viewer's own scrollers never engage.
    <div
      ref={executorRef}
      data-testid="query-tab"
      style={{ height: '100%', position: 'relative', display: 'flex', flexDirection: 'column' }}
    >
      {/* Portal target for tab fullscreen */}
      <div
        ref={overlayRef}
        className={isTabFullscreen ? 'absolute inset-0 z-50 flex flex-col' : 'hidden'}
        style={isTabFullscreen ? { backgroundColor: 'var(--color-background)' } : undefined}
      />
      {/* Renders nothing unless an AI client is waiting on this tab (or its request timed out). */}
      <ReviewBanner tabId={tabId} />
      {/* Renders nothing unless another window saved this tab's code under it. */}
      <CodeConflictBanner tabId={tabId} />
      {/* Renders nothing unless the tab's connection is gone. */}
      <ConnectionUnavailableBanner tabId={tabId} />
      <Group
        orientation="vertical"
        style={{ flex: 1, minHeight: 0 }}
        groupRef={groupRef}
        // Only a drag is the user's height: the fit and a fullscreen restore are not saved.
        onLayoutChanged={(layout, meta) => {
          if (meta.isUserInteraction) onLayoutChange(layout);
        }}
      >
        <Panel
          id="editor-panel"
          panelRef={editorPanelRef}
          defaultSize={editorDefault}
          minSize="0%"
          maxSize="100%"
        >
          <div
            data-testid="query-editor"
            style={{
              height: '100%',
              position: 'relative',
              display: 'flex',
              flexDirection: 'column'
            }}
          >
            <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
              {editorMode === 'builder' ? (
                <AggregationBuilder
                  api={aggregationBuilderApi}
                  tabId={tabId}
                  code={getEditorCode(tabId) || code}
                  connectionId={connectionId || ''}
                  dbName={dbName || ''}
                  dbSchemas={dbSchemas}
                  relationshipHints={relationshipHints}
                  defaultCollection={queryTab?.result?.collectionName}
                  onChange={onCodeChange}
                  initialBuilderStages={queryTab?.builderStages}
                  initialBuilderCollectionName={queryTab?.builderCollectionName}
                />
              ) : (
                <EditorWrapper
                  tabId={tabId}
                  code={getEditorCode(tabId) || code}
                  dbSchemas={dbSchemas}
                  relationshipHints={relationshipHints}
                  onChange={onCodeChange}
                  onCollectionsDetected={onCollectionsDetected}
                  onContentHeight={onContentHeightRef.current}
                />
              )}
            </div>
            {/*
              Both modes. The builder's stage editors read the same `dbSchemas` the code
              editor's autocomplete does, so a missing schema limits it in the same way. In the
              layout, not over the editor's last lines.
            */}
            {schemaBanner.show && <SchemaStrip banner={schemaBanner} />}
          </div>
        </Panel>
        {/* Same classes as `primitives/layout/resizablePanel`'s separator.

            No `data-testid` on it: `react-resizable-panels@4`'s `Separator` forwards `className`
            and `style` and DROPS unknown props. It renders its own `data-separator`, which is
            what `bun run video`'s drag step addresses, scoped to `query-tab`. */}
        {!isTabFullscreen && (
          <Separator
            className="bg-border hover:bg-primary transition-colors"
            style={{ height: '4px', cursor: 'row-resize' }}
          />
        )}
        <Panel id="result-panel" minSize="0%" maxSize="100%">
          <ResultViewer
            key={`result-${tabId}`}
            api={resultViewer}
            tabFullscreenTarget={isTabFullscreen ? overlayEl : null}
            isSmall={isResultSmall}
          />
        </Panel>
      </Group>
    </div>
  );
});
