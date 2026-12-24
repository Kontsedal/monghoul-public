/**
 * The key browser's inspector: the head
 * with the key's name, its buttons and its fact line (`RedisInspectorHead`), which also
 * holds the key actions: Set TTL, Remove TTL, Rename and Delete. Under
 * it, the band with the note, the outcome and the draft; a key that is gone offers Close
 * there. Then the value's view by its type: its toolbar with
 * the tabs and the edit bar's buttons, a one-line edit form, the value, and the
 * footer with the count and Load more. A form with a text box takes the value's place while it is
 * open, and a row's edits are in its menu. A hash value, a list item and a score edit in
 * their cell.
 */
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { RedisJsonValue } from '../values/redisJsonValue';
import { RedisOtherValue } from '../values/redisOtherValue';
import { RedisStreamValue } from '../values/redisStreamValue';
import { RedisStringValue } from '../values/redisStringValue';
import { RedisTableValue } from '../values/redisTableValue';
import { RedisValueToolbar } from '../values/redisValueToolbar';
import { RedisBand } from './redisBand';
import { RedisEditBar, type RedisEditSlots } from './redisEditBar';
import { RedisInspectorHead } from './redisInspectorHead';

/** The view of an `ok` value, by its type and shape, with the edit bar's parts. */
function ValueOf({
  c,
  state,
  edit
}: {
  c: RedisBrowserBridge;
  state: RedisInspectorState;
  edit: RedisEditSlots | null;
}) {
  const value = state.value;
  if (!value) return null;
  if (state.fact?.type === 'ReJSON-RL') return <RedisJsonValue c={c} state={state} edit={edit} />;
  if (state.fact?.type === 'stream') return <RedisStreamValue c={c} state={state} edit={edit} />;
  if (value.shape === 'string') return <RedisStringValue c={c} edit={edit} />;
  if (value.shape === 'table') {
    return (
      <div className="flex flex-col gap-2 min-h-0 flex-1">
        {/* A hash, a list, a set or a sorted set has no tabs: the row holds the edit buttons. */}
        <RedisValueToolbar left={edit?.buttons} />
        {edit?.form}
        {edit?.area ?? (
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
  if (value.shape === 'none') {
    return (
      <RedisOtherValue
        base64={state.base64}
        infoCommand={value.infoCommand}
        onCopy={c.keyActions.copyCommand}
        onOpenInConsole={c.keyActions.openInConsole}
      />
    );
  }
  return null;
}

export function RedisKeyInspector({
  c,
  isActive = true
}: {
  c: RedisBrowserBridge;
  /** The tab shows: the TTL counts down only then. */
  isActive?: boolean;
}) {
  const state = c.inspector;
  if (!state) {
    return (
      <div className="p-3 text-xs text-foreground-tertiary" data-testid="redis-key-inspector">
        Select a key to see its details.
      </div>
    );
  }
  return (
    <section
      aria-label="Key details"
      className="flex flex-col gap-3 p-3 min-w-0 h-full overflow-auto"
      data-testid="redis-key-inspector"
    >
      <RedisInspectorHead c={c} state={state} isActive={isActive} />
      {/* The note, the outcome and the draft, which shows also over a key that changed or is
          gone. */}
      <RedisBand c={c} />
      {state.answer === 'ok' ? (
        <RedisEditBar c={c}>{(edit) => <ValueOf c={c} state={state} edit={edit} />}</RedisEditBar>
      ) : null}
    </section>
  );
}
