/**
 * The inspector's band: the rows between the fact line and the value. The note says what
 * the inspector shows in place of a value, in its tone, with the one button that acts on it:
 * Refresh or Close. The outcome row says how the last key action or Apply ended, with
 * Dismiss, as the SQL outcome band has: it clears both outcomes, so an older one
 * does not show in its place. A direct change of one value (Stage edits off) adds Undo. An Apply's added part off the grid's page offers Show it, and one
 * past the loaded rows Load more. The draft's rows follow. With no row the band takes no
 * space.
 */
import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { type BandNote, bandRows } from '@renderer/features/redis/inspector/redisInspector.band';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { Button } from '@renderer/primitives/form/button';
import { CHECK_KEYS_TITLE } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { MouseEvent } from 'react';
import { MdOpenInNew } from 'react-icons/md';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { RedisDraftStrip } from './redisDraftStrip';

/** A bridge with no direct writes offers no Undo. */
const NO_UNDO = signal(false);

const ACTION_LABEL: Readonly<Record<NonNullable<BandNote['action']>, string>> = {
  refresh: 'Refresh',
  close: 'Close'
};

export function RedisBand({ c }: { c: RedisBrowserBridge }) {
  const keyOutcome = useValue(c.keyWrites.outcome);
  const draftOutcome = useValue(c.edit.outcome);
  // A direct change of one value writes its old value back (Stage edits off).
  const undoable = useValue(c.direct?.undoable ?? NO_UNDO);
  const grid = c.inspectorTable.grid;
  const order = useValue(grid.ordered);
  const pageSize = useValue(grid.pageSize);
  const page = useValue(grid.page);
  const state = c.inspector;
  if (!state) return null;
  const { note, outcome } = bandRows({
    state,
    database: c.database,
    keyOutcome,
    draftOutcome,
    readCount: c.readCount,
    moreCount: c.moreCount,
    grid: { order, pageSize, page }
  });
  const show = outcome?.show;
  const act = (event: MouseEvent<HTMLButtonElement>) => {
    if (note?.action !== 'close') {
      c.refreshInspector();
      return;
    }
    // The button goes with the details: the focus goes to the key list.
    const list = event.currentTarget
      .closest('[data-testid="redis-key-browser"]')
      ?.querySelector<HTMLElement>('[role="tree"]');
    c.closeInspector();
    list?.focus();
  };
  return (
    // An empty band leaves the flow, so it adds no gap. Each row is its own status or alert, so
    // the band is no live region: a screen reader reads a line once. The rows
    // reach the panel's edges, so their text lines up with the head's.
    <div
      className="-mx-3 flex flex-col min-w-0 border-t empty:absolute empty:border-t-0"
      style={{ borderColor: 'var(--color-border)' }}
      data-testid="redis-inspector-band"
    >
      {/* A failed read shows two Refresh buttons on purpose: this one sits beside the sentence that
          says what failed, and the head's icon stays where it always is. Hiding the head's would
          move Copy Name, Pin and the key menu one slot to the left, which costs the user more
          than a repeated action does. */}
      {note ? (
        <ResultStrip
          tone={note.tone}
          role={note.tone === 'error' ? 'alert' : 'status'}
          data-testid="redis-inspector-note"
          actions={
            note.action ? (
              <Button
                variant="tint"
                size="2xs"
                onClick={act}
                data-testid={`redis-band-${note.action}`}
              >
                {ACTION_LABEL[note.action]}
              </Button>
            ) : undefined
          }
        >
          <span className="min-w-0 break-words" title={note.title}>
            {note.text}
          </span>
        </ResultStrip>
      ) : null}
      {outcome ? (
        <ResultStrip
          tone={outcome.tone}
          role={outcome.tone === 'success' ? 'status' : 'alert'}
          data-testid={outcome.id === 'key' ? 'redis-key-outcome' : 'redis-draft-outcome'}
          actions={
            <>
              {show ? (
                <Button
                  variant="ghost"
                  size="2xs"
                  onClick={() =>
                    show.kind === 'page' ? grid.setPage(show.page) : c.loadMoreInspector()
                  }
                  disabled={show.kind === 'more' && !c.inspectorCanLoadMore}
                  data-testid="redis-outcome-show"
                >
                  {show.kind === 'page' ? show.label : 'Load more'}
                </Button>
              ) : null}
              {outcome.id === 'draft' && undoable ? (
                <Button
                  variant="secondary"
                  size="2xs"
                  onClick={() => c.direct.undo()}
                  data-testid="redis-outcome-undo"
                >
                  Undo
                </Button>
              ) : null}
              {outcome.check ? (
                <Button
                  variant="ghost"
                  size="2xs"
                  onClick={() => c.keyWrites.checkKeys(outcome.check ?? [])}
                  title={CHECK_KEYS_TITLE}
                  data-testid="redis-key-check"
                >
                  <MdOpenInNew size={11} aria-hidden="true" />
                  {outcome.check.length === 1 ? 'Check key' : 'Check keys'}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="2xs"
                // The row shows the newer of two outcomes: both go, so the older one does not
                // come back in its place. The draft stays.
                onClick={() => {
                  c.keyWrites.clearOutcome();
                  c.edit.dismissOutcome();
                }}
                data-testid="redis-outcome-dismiss"
              >
                Dismiss
              </Button>
            </>
          }
        >
          <span className="min-w-0 break-words">{outcome.text}</span>
        </ResultStrip>
      ) : null}
      <RedisDraftStrip c={c} />
    </div>
  );
}
