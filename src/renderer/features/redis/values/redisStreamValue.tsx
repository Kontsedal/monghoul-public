/**
 * A stream in the key inspector: Entries,
 * Groups and Info tabs. Entries is the grid of the entries, or past 128 field columns the `XRANGE`
 * reply in the nested tree. Groups is the grid of the consumer groups with the grid of their
 * consumers under it, and a note when the server refused them or a bound cut them. Info is
 * `XINFO STREAM` in the nested tree, and it shows only when the read has it. The tabs
 * and the edit buttons sit in the value toolbar.
 */

import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { replyDocumentOf } from '@renderer/features/redis/redisReplyDocument';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import type { RedisEditSlots } from '../inspector/redisEditBar';
import { RedisTableValue } from './redisTableValue';
import { RedisValueFooter } from './redisValueFooter';
import { RedisValueToolbar } from './redisValueToolbar';

const TABS = [
  { key: 'entries' as const, label: 'Entries' },
  { key: 'groups' as const, label: 'Groups' }
];
const INFO_TAB = { key: 'info' as const, label: 'Info', description: 'XINFO STREAM' };

/** Why the groups are missing or short, in words. */
export function groupNotes(state: RedisInspectorState): string[] {
  const value = state.value;
  const extra = value?.shape === 'table' || value?.shape === 'reply' ? value.extra : undefined;
  return [
    ...(extra?.groupsState === 'denied' ? ['No permission to read the consumer groups.'] : []),
    ...(extra?.groupsState === 'unavailable' ? ['The server did not answer the group list.'] : []),
    ...(extra?.consumersState === 'denied' ? ['No permission to read the consumers.'] : []),
    ...(extra?.consumersState === 'unavailable'
      ? ['The server did not answer the consumers.']
      : []),
    ...(extra?.groupsCut ? ['Showing the first 100 groups and 100 consumers of each.'] : [])
  ];
}

export function RedisStreamValue({
  c,
  state,
  edit = null
}: {
  c: RedisBrowserBridge;
  state: RedisInspectorState;
  /** The edit bar's buttons and form; a form over the value. */
  edit?: RedisEditSlots | null;
}) {
  const value = state.value;
  const extra = value?.shape === 'table' || value?.shape === 'reply' ? value.extra : undefined;
  const notes = groupNotes(state);
  // A read with no stream info shows Entries in place of Info.
  const tab =
    c.inspectorTab === 'groups' || (c.inspectorTab === 'info' && extra?.info)
      ? c.inspectorTab
      : 'entries';
  return (
    <div className="flex flex-col gap-2 min-h-0 flex-1" data-testid="redis-stream-value">
      <RedisValueToolbar
        left={
          <>
            <SegmentedGroup
              options={extra?.info ? [...TABS, INFO_TAB] : TABS}
              value={tab}
              onChange={c.setInspectorTab}
              ariaLabel="Stream view"
              testIdPrefix="redis-value-tab"
            />
            {edit?.buttons}
          </>
        }
      />
      {edit?.form}
      {/* Add Entry takes the tab's place while it is open; the tab comes back after. */}
      {edit?.area ? (
        edit.area
      ) : tab === 'info' && extra?.info ? (
        <div
          className="min-h-40 flex-1 rounded border overflow-auto"
          style={{ borderColor: 'var(--color-border)' }}
          data-testid="redis-stream-info"
        >
          <NestedDataViewer
            value={replyDocumentOf(extra.info)}
            field="XINFO STREAM"
            isSmall={c.inspectorSmall}
            resultGeneration={state.base64}
          />
        </div>
      ) : tab === 'groups' ? (
        <div className="flex flex-col gap-2 min-h-0 flex-1">
          {notes.length > 0 ? (
            <ResultStrip tone="warning">
              {notes.map((note) => (
                <span key={note}>{note}</span>
              ))}
            </ResultStrip>
          ) : null}
          {extra?.groups ? <RedisTableValue table={c.inspectorGroups} state={state} /> : null}
          {extra?.consumers ? (
            <>
              <div className="text-xs text-foreground-secondary">Consumers</div>
              <RedisTableValue table={c.inspectorConsumers} state={state} />
            </>
          ) : null}
        </div>
      ) : value?.shape === 'reply' ? (
        <div className="flex flex-col gap-2 min-h-0 flex-1">
          <ResultStrip tone="warning">
            The entries have more than 128 fields, so they show as the server's reply.
          </ResultStrip>
          <div
            className="flex flex-col min-h-40 flex-1 rounded border overflow-hidden"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <div className="flex-1 min-h-0 overflow-auto">
              <NestedDataViewer
                value={replyDocumentOf(value.reply)}
                field="entries"
                isSmall={c.inspectorSmall}
                resultGeneration={state.base64}
              />
            </div>
            <RedisValueFooter
              state={state}
              canLoadMore={c.inspectorCanLoadMore}
              onLoadMore={c.loadMoreInspector}
            />
          </div>
        </div>
      ) : (
        <RedisTableValue
          table={c.inspectorTable}
          state={state}
          more={{ canLoadMore: c.inspectorCanLoadMore, onLoadMore: c.loadMoreInspector }}
          hint={edit?.hint ?? null}
        />
      )}
    </div>
  );
}
