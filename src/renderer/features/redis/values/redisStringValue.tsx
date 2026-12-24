/**
 * A string value in the key inspector: the
 * Text and Hex tabs, and Copy Value, Copy Value as Base64 and Copy Value Escaped with the exact bytes.
 * A binary value opens on Hex. The tabs and the edit buttons sit in the value toolbar with the Copy
 * menu, and a value read in parts has its footer with Load more under the text.
 */

import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { HexView } from '@renderer/results/views/hexView';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import type { RedisEditSlots } from '../inspector/redisEditBar';
import { RedisCopyMenu } from './redisCopyMenu';
import { RedisValueFooter } from './redisValueFooter';
import { RedisValueText } from './redisValueText';
import { RedisValueToolbar } from './redisValueToolbar';

const TABS = [
  { key: 'text' as const, label: 'Text' },
  { key: 'hex' as const, label: 'Hex' }
];
/** A string that holds a whole JSON document also shows it as JSON. */
const JSON_TAB = { key: 'json' as const, label: 'JSON', description: 'Shown as JSON' };

export function RedisStringValue({
  c,
  edit = null
}: {
  c: RedisBrowserBridge;
  /** The edit bar's buttons and form; a form over the value. */
  edit?: RedisEditSlots | null;
}) {
  const value = c.inspectorString;
  if (!value) return null;
  // A copy of a value not whole says how many bytes of how many.
  const size = c.inspector?.fact?.size?.count;
  const total = size === undefined ? undefined : Number(size);
  return (
    <div className="flex flex-col gap-2 min-h-0 flex-1" data-testid="redis-string-value">
      <RedisValueToolbar
        left={
          <>
            <SegmentedGroup
              options={c.inspectorJson ? [...TABS, JSON_TAB] : TABS}
              value={
                c.inspectorTab === 'json' && !c.inspectorJson ? 'text' : (c.inspectorTab as 'text')
              }
              onChange={c.setInspectorTab}
              ariaLabel="Value view"
              testIdPrefix="redis-value-tab"
            />
            {edit?.buttons}
          </>
        }
        right={
          <RedisCopyMenu
            items={[
              {
                id: 'copy-value',
                label: 'Copy Value',
                onClick: () => c.keyActions.copyValue(value.shown, total)
              },
              {
                id: 'copy-value-base64',
                label: 'Copy Value as Base64',
                onClick: () => c.keyActions.copyValueBase64(value.shown, total)
              },
              {
                id: 'copy-value-escaped',
                label: 'Copy Value Escaped',
                onClick: () => c.keyActions.copyValueEscaped(value.shown, total)
              }
            ]}
          />
        }
      />
      {edit?.form}
      {/* Edit Value takes the value's place while it is open; the tab comes back after. */}
      {edit?.area ?? (
        <div
          className="flex flex-col min-h-40 flex-1 rounded border overflow-hidden"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <div className="flex-1 min-h-0">
            {c.inspectorTab === 'hex' ? (
              <HexView bytes={value.bytes} />
            ) : c.inspectorTab === 'json' && c.inspectorJson?.document != null ? (
              <NestedDataViewer
                value={c.inspectorJson.document}
                field="value"
                isSmall={c.inspectorSmall}
                resultGeneration={c.inspector?.base64 ?? ''}
              />
            ) : (
              <div className="flex flex-col h-full min-h-0">
                {value.textCut ? (
                  <ResultStrip tone="warning">
                    The Text tab shows the first 2 MiB. The Hex tab shows every byte loaded.
                  </ResultStrip>
                ) : null}
                <div className="flex-1 min-h-0">
                  <RedisValueText rows={value.rows} />
                </div>
              </div>
            )}
          </div>
          {c.inspector ? (
            <RedisValueFooter
              state={c.inspector}
              canLoadMore={c.inspectorCanLoadMore}
              onLoadMore={c.loadMoreInspector}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
