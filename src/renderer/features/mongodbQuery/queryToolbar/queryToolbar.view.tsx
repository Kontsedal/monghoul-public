import { Dropdown } from '@renderer/components/dropdown';
import { TabToolbar } from '@renderer/components/tabToolbar';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { memo, useId } from 'react';
import {
  MdAccountTree,
  MdBookmark,
  MdBookmarkBorder,
  MdDns,
  MdSchema,
  MdSpeed,
  MdStorage,
  MdSync,
  MdPlayArrow as PlayArrowIcon
} from 'react-icons/md';
import { DateHelper } from './dateHelper';
import type { QueryToolbarController } from './queryToolbar.view.types';
import { QueryToolbarExplainMenu } from './queryToolbarExplainMenu';
import { QueryToolbarRunMenu } from './queryToolbarRunMenu';

export const QueryToolbarView = memo(function QueryToolbarView({
  controller,
  connectionId,
  dbName,
  className = ''
}: {
  controller: QueryToolbarController;
  connectionId: string;
  dbName: string;
  className?: string;
}) {
  const {
    toolbarRef,
    hideLabels,
    hideDropdownIcons,
    hideDateHelper,
    dateHelperApi,
    hideSelectors,
    isExecuting,
    isExplaining,
    isStopPending,
    isExecuteDisabled,
    isExplainDisabled,
    onExecute,
    onStop,
    onExplain,
    runTitle = 'Run the query',
    runLabel = 'Run',
    stopLabel = 'Stop',
    explainTitle = 'Run explain plan (appends .explain() without modifying your code)',
    runMenu,
    explainMenu,
    schemaSelector,
    connectionOptions,
    databaseOptions,
    replicaOptions,
    onConnectionChange,
    onDatabaseChange,
    onReadPreferenceChange,
    targetLockReason,
    hasReplicaSet,
    readPreference,
    editorMode,
    onEditorModeSelect,
    favoriteId,
    hasCode,
    onSaveFavorite,
    onUpdateFavorite,
    onRemoveFavorite,
    isSavingFavorite,
    isSyncingFavorite,
    isRemovingFavorite,
    toolbarVisible,
    showExecuteDivider,
    showBuilderFavoritesDivider
  } = controller;
  const runReasonId = `${useId()}-run-reason`;

  /*
   * One height and one corner for every control in this strip: `h-6` and `rounded-md`. `h-6` is
   * the height `Input`, `Select` and `Button` give their `xs` step, so the row uses the ladder the
   * form primitives agree on. The shared `components/dropdown` and `components/toolbarButton`
   * carry the same size.
   *
   * Icons take one of two sizes: 13px beside a label, where the icon decorates a word that carries
   * the meaning, and 15px for a button that is only an icon.
   */
  return (
    /*
      `TabToolbar` owns the 33px box (a 24px control row in 4px padding,
      `guides/tab-conventions.md`). No wrap: a wrapping row would drop the right-hand group and
      double the height, so the dropdowns carry `min-w-0` and a `truncate` label and give way.
      `queryToolbar.widths.ts` decides what hides at which width.
    */
    <TabToolbar
      ref={toolbarRef}
      data-testid="query-toolbar"
      nowrap
      className={`query-toolbar ${className}`}
      right={
        <>
          {/* A toggle that always says "Builder", lit while the builder is open. The code editor
              is where most tabs stay, so the way into the builder is one quiet button. */}
          {toolbarVisible.builder && (
            <ToolbarButton
              onClick={() => onEditorModeSelect(editorMode === 'builder' ? 'code' : 'builder')}
              active={editorMode === 'builder'}
              aria-pressed={editorMode === 'builder'}
              title={
                editorMode === 'builder'
                  ? 'Close the aggregation builder'
                  : 'Open the aggregation builder'
              }
              aria-label="Aggregation builder"
              className="toolbar-builder-toggle"
              data-testid="query-mode-builder"
            >
              <MdAccountTree size={13} aria-hidden="true" />
              {!hideLabels && <span className="text-10 font-medium">Builder</span>}
            </ToolbarButton>
          )}

          {showBuilderFavoritesDivider && (
            <div
              className="toolbar-divider h-4 w-px shrink-0"
              style={{ backgroundColor: 'var(--color-border)' }}
            />
          )}

          {toolbarVisible.favorites &&
            (favoriteId ? (
              <>
                <button
                  type="button"
                  data-testid="query-favorite-remove-btn"
                  onClick={onRemoveFavorite}
                  disabled={isExecuting || isRemovingFavorite}
                  className="shrink-0 h-6 w-6 flex items-center justify-center rounded-md transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-warning bg-transparent enabled:hover:bg-hover"
                  title="Remove from favorites"
                >
                  <MdBookmark size={15} />
                </button>
                <button
                  type="button"
                  data-testid="query-favorite-sync-btn"
                  onClick={onUpdateFavorite}
                  disabled={isExecuting || isSyncingFavorite}
                  className="shrink-0 h-6 w-6 flex items-center justify-center rounded-md transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-foreground-tertiary bg-transparent enabled:hover:text-foreground enabled:hover:bg-hover"
                  title="Update favorite with current query state"
                >
                  <MdSync size={15} />
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="query-favorite-btn"
                onClick={onSaveFavorite}
                disabled={isExecuting || !hasCode || isSavingFavorite}
                className="shrink-0 h-6 w-6 flex items-center justify-center rounded-md transition-[color,background-color,transform] duration-200 disabled:opacity-30 disabled:cursor-not-allowed active:scale-95 text-foreground-tertiary bg-transparent enabled:hover:text-warning enabled:hover:bg-hover"
                title="Save as favorite query"
              >
                <MdBookmarkBorder size={15} />
              </button>
            ))}
        </>
      }
    >
      {isExecuting ? (
        <button
          type="button"
          data-testid="query-stop-btn"
          onClick={onStop}
          disabled={isStopPending}
          /* The name, because the label beside it is not one at every width: below the row's
             `noLabels` tier Stop renders as a bare spinning ring that reads as a loading
             indicator. */
          title={stopLabel === 'Stop' ? 'Stop the running query' : stopLabel}
          aria-label={stopLabel === 'Stop' ? 'Stop the running query' : stopLabel}
          className="group relative h-6 px-1.5 rounded-md transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1 shrink-0 active:scale-[0.98] border-none bg-error text-action-text enabled:hover:opacity-85"
        >
          <span className="flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-full border-2 border-t-transparent animate-spin shrink-0"
              style={{
                borderColor: 'color-mix(in srgb, var(--color-action-text) 30%, transparent)',
                borderTopColor: 'var(--color-action-text)'
              }}
            />
            {!hideLabels && (
              <span
                className="text-10 font-medium whitespace-nowrap"
                style={{ color: 'var(--color-action-text)' }}
              >
                {stopLabel}
              </span>
            )}
          </span>
        </button>
      ) : (
        /* A SQL draft's Run carries its menu on a joined chevron: Run all and the commit
           mode wait there, so the row keeps one primary action, as on a MongoDB tab. */
        <span className="flex items-center shrink-0">
          <button
            type="button"
            data-testid="query-run-btn"
            onClick={onExecute}
            disabled={isExecuteDisabled}
            /* The name is the short run label, so it holds where the text label is hidden. The title
               is for the pointer. While Run is off, the title is its reason, and a screen reader
               gets the same words as the description, from the hidden span below. */
            title={runTitle}
            aria-label={runLabel}
            aria-describedby={isExecuteDisabled ? runReasonId : undefined}
            className={`group h-6 px-1.5 ${runMenu ? 'rounded-l-md' : 'rounded-md'} transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1 shrink-0 active:scale-[0.98] border-none bg-action text-action-text enabled:hover:bg-secondary`}
          >
            <PlayArrowIcon size={13} className="shrink-0" style={{ color: 'inherit' }} />
            {!hideLabels && (
              <span
                className="text-10 font-medium transition-colors whitespace-nowrap"
                style={{ color: 'inherit' }}
              >
                {runLabel}
              </span>
            )}
          </button>
          {isExecuteDisabled ? (
            <span id={runReasonId} className="sr-only">
              {runTitle}
            </span>
          ) : null}
          {runMenu && <QueryToolbarRunMenu menu={runMenu} />}
        </span>
      )}

      {/* A SQL draft's Explain carries its menu on a joined chevron. */}
      {toolbarVisible.explain && (
        <span className="flex items-center shrink-0">
          <button
            type="button"
            data-testid="query-explain-btn"
            onClick={onExplain}
            disabled={isExplainDisabled}
            /* A disabled button keeps its `title`, so a pointer reads why it is off, and a screen reader
             reads it as the description. The name stays "Explain" even where the label is hidden,
             so the title is never taken for the name. */
            aria-label="Explain"
            className={`toolbar-explain-btn group h-6 px-1.5 ${explainMenu ? 'rounded-l-md' : 'rounded-md'} transition-colors duration-200 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-1 shrink-0 active:scale-[0.98] border-none text-foreground-tertiary bg-transparent enabled:hover:text-foreground-secondary enabled:hover:bg-hover`}
            title={explainTitle}
          >
            {isExplaining ? (
              <span className="w-2.5 h-2.5 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" />
            ) : (
              <MdSpeed size={13} className="shrink-0" />
            )}
            {!hideLabels && <span className="text-10 font-medium whitespace-nowrap">Explain</span>}
          </button>
          {explainMenu && <QueryToolbarExplainMenu menu={explainMenu} />}
        </span>
      )}

      {showExecuteDivider && (
        <div
          className="toolbar-divider h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--color-border)' }}
        />
      )}

      {/* The three selectors are disabled while a query RUNS, and while an assistant's request
          waits for review, whose target stays (`targetLockReason`). Not while their own write is
          in flight: the controller patches the new target in optimistically, so there is nothing
          to wait for on screen. The execute path waits for the write instead
          (`settleTargetWrites`). */}
      {toolbarVisible.selectors && !hideSelectors && (
        <>
          <Dropdown
            data-testid="query-connection-selector"
            options={connectionOptions}
            value={connectionId}
            onChange={onConnectionChange}
            placeholder="Connection"
            disabled={isExecuting || targetLockReason !== undefined}
            disabledReason={targetLockReason}
            className="min-w-0"
            searchable={connectionOptions.length > 5}
          />
          <Dropdown
            data-testid="query-database-selector"
            options={databaseOptions}
            value={dbName}
            onChange={onDatabaseChange}
            placeholder="Database"
            /* The LEADING icon goes before the name does. It repeats what the dropdown's own
               text already says, where the name is the only thing on this row whose length
               nobody chose. `queryToolbar.widths.ts` ranks the two. */
            icon={hideDropdownIcons ? undefined : <MdStorage size={13} />}
            disabled={databaseOptions.length === 0 || isExecuting || targetLockReason !== undefined}
            disabledReason={targetLockReason}
            className="min-w-0"
            searchable={databaseOptions.length > 5}
          />
          {hasReplicaSet && replicaOptions.length > 0 && (
            <Dropdown
              options={replicaOptions}
              value={readPreference}
              onChange={onReadPreferenceChange}
              placeholder="Primary"
              icon={hideDropdownIcons ? undefined : <MdDns size={13} />}
              disabled={isExecuting}
              className="min-w-0"
            />
          )}
          {schemaSelector && (
            <Dropdown
              data-testid="query-schema-selector"
              options={schemaSelector.options}
              value={schemaSelector.value}
              onChange={schemaSelector.onChange}
              placeholder="Schema"
              icon={hideDropdownIcons ? undefined : <MdSchema size={13} />}
              disabled={isExecuting || targetLockReason !== undefined}
              disabledReason={targetLockReason}
              className="min-w-0"
              searchable={schemaSelector.options.length > 5}
            />
          )}
        </>
      )}

      {toolbarVisible.dateHelper && !hideDateHelper && (
        <div className="toolbar-date-helper shrink-0">
          <DateHelper api={dateHelperApi} />
        </div>
      )}
    </TabToolbar>
  );
});
