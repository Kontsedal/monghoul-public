/**
 * A JSON key in the key inspector: the
 * document in the nested tree, read losslessly, and its exact text re-indented in Raw. A document
 * over 1 MiB shows its top-level keys in the grid, and a JSON path reads one part of it; Back
 * reads the whole key again. A cut text has no tree, and a note says to read a path. The tabs,
 * the edit buttons and the path field sit in the value toolbar. Edit Value comes before
 * the path field, so it does not read as an edit at the path: it edits the whole document.
 */

import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import type { RedisEditSlots } from '../inspector/redisEditBar';
import { RedisTableValue } from './redisTableValue';
import { RedisValueText } from './redisValueText';
import { RedisValueToolbar } from './redisValueToolbar';

const TABS = [
  { key: 'tree' as const, label: 'Tree' },
  { key: 'raw' as const, label: 'Raw' }
];

/** The path field: Read sends the path, Back reads the whole key again. */
function PathField({ c, state }: { c: RedisBrowserBridge; state: RedisInspectorState }) {
  return (
    // No `min-w-0`: the form keeps the field and Read on one line, so a narrow toolbar wraps the
    // form to its own line instead of pushing Read out of it (layout check, 340 px).
    <form
      className="flex flex-1 flex-wrap items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const path = String(new FormData(event.currentTarget).get('path') ?? '').trim();
        if (path !== '') c.readInspectorPath(path);
      }}
    >
      <Input
        name="path"
        inputSize="sm"
        placeholder="$.users[0]"
        aria-label="JSON path"
        defaultValue={state.path ?? ''}
        wrapperClassName="flex-1 min-w-32"
        data-testid="redis-json-path"
      />
      <Button type="submit" variant="secondary" size="xs" data-testid="redis-json-read">
        Read
      </Button>
      {state.path !== undefined ? (
        // A button in a form submits it by default: Back would then read the path again.
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => c.readInspectorPath(null)}
        >
          Back
        </Button>
      ) : null}
    </form>
  );
}

export function RedisJsonValue({
  c,
  state,
  edit = null
}: {
  c: RedisBrowserBridge;
  state: RedisInspectorState;
  /** The edit bar's buttons and form; a form over the value. */
  edit?: RedisEditSlots | null;
}) {
  // Over 1 MiB: the top-level keys, and a path reads a part.
  if (state.value?.shape === 'table') {
    return (
      <div className="flex flex-col gap-2 min-h-0 flex-1" data-testid="redis-json-value">
        <div className="text-xs text-foreground-secondary">
          The document is over 1 MiB: its top-level keys show. Read a path for a part of it.
        </div>
        <RedisValueToolbar
          left={
            <>
              {edit?.buttons}
              <PathField c={c} state={state} />
            </>
          }
        />
        {edit?.form}
        {edit?.area ?? <RedisTableValue table={c.inspectorTable} state={state} />}
      </div>
    );
  }
  const json = c.inspectorJson;
  if (!json) return null;
  const tab = json.document === null ? 'raw' : c.inspectorTab;
  return (
    <div className="flex flex-col gap-2 min-h-0 flex-1" data-testid="redis-json-value">
      <RedisValueToolbar
        left={
          <>
            {json.document !== null ? (
              <SegmentedGroup
                options={TABS}
                value={tab === 'raw' ? 'raw' : 'tree'}
                onChange={c.setInspectorTab}
                ariaLabel="Value view"
                testIdPrefix="redis-value-tab"
              />
            ) : null}
            {edit?.buttons}
            <PathField c={c} state={state} />
          </>
        }
      />
      {edit?.form}
      {/* Edit Value takes the document's place while it is open; the tab comes back after. */}
      {edit?.area ?? (
        <>
          {json.cut ? (
            <ResultStrip tone="warning">
              The JSON text is cut at 1 MiB. Read a path for the rest.
            </ResultStrip>
          ) : null}
          <div
            className="min-h-40 flex-1 rounded border overflow-auto"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {tab === 'raw' || json.document === null ? (
              <RedisValueText rows={json.rows} />
            ) : (
              <NestedDataViewer
                value={json.document}
                field={state.path ?? 'document'}
                isSmall={c.inspectorSmall}
                resultGeneration={`${state.base64}:${state.path ?? ''}`}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
