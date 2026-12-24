/**
 * The draft rows of the inspector's band, in the SQL draft strip's words: the pending count, the
 * staged list and Discard and Apply. Each line starts with Added, Changed or Deleted in its colour
 * and ends with Undo, because a staged part may not be on the grid yet. A stale draft offers Copy
 * draft, Discard and Refresh, with a reason when the note and outcome above do not give one. After
 * a conflict or unknown outcome the key was read again, so the button is Discard. No Review (the
 * plan's lines are the review) and no Stop (a block cannot stop). A Refresh that did not show every
 * staged part offers Check them; after a conflict, Keep my changes reapplies onto the new values.
 */
import { useValue } from '@kontsedal/olas-react';
import {
  type RedisDraftStale,
  UNCHECKED_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import { KEEP_REFRESH_TEXT } from '@renderer/features/redis/inspector/redisInspector.recheck';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { Button } from '@renderer/primitives/form/button';
import { CHECK_KEYS_TITLE } from '@renderer/workspace/providers/redis/openRedisCheck';
import { MdOpenInNew } from 'react-icons/md';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';

/**
 * What a stale draft's row says. A conflict and an unknown outcome have no row:
 * the band's outcome row says what happened, and the buttons say what to do.
 */
export const STALE_WORDS: Readonly<Partial<Record<RedisDraftStale, string>>> = {
  changed: 'The changes cannot be applied. Copy them or discard them.',
  gone: 'The changes cannot be applied. Copy them or discard them.',
  refreshed: 'The key was read again after you staged these changes. Copy them or discard them.'
};

/**
 * The stale states whose Apply read the key again already, so Discard needs no read of its own:
 * a conflict and an unknown outcome.
 */
const READ_AFTER_APPLY: ReadonlySet<RedisDraftStale> = new Set(['conflict', 'unknown']);

/** The word and the colour of each kind of staged line. */
const KIND_LOOK = {
  add: { word: 'Added', color: 'var(--color-success)' },
  change: { word: 'Changed', color: 'var(--color-warning)' },
  delete: { word: 'Deleted', color: 'var(--color-error)' }
} as const;

export function RedisDraftStrip({ c }: { c: RedisBrowserBridge }) {
  const count = useValue(c.edit.count);
  const lines = useValue(c.edit.lines);
  const stale = useValue(c.edit.stale);
  const busy = useValue(c.edit.busy);
  const lastPart = useValue(c.edit.lastPart);
  const unchecked = useValue(c.edit.unchecked);
  const checking = useValue(c.edit.checking);
  const checkFailed = useValue(c.edit.checkFailed);
  const canKeep = useValue(c.edit.canKeep);
  if (count === 0) return null;
  const pending = `${count} pending ${count === 1 ? 'change' : 'changes'}`;
  // A conflict whose read after it failed or stopped: no read is coming.
  const keepWaits = stale === 'conflict' && !canKeep && c.inspector?.phase === 'done';
  const why = unchecked
    ? UNCHECKED_TEXT
    : keepWaits
      ? KEEP_REFRESH_TEXT
      : stale
        ? STALE_WORDS[stale]
        : undefined;
  return (
    <div className="flex flex-col min-w-0" data-testid="redis-draft-strip">
      <ResultStrip
        tone={stale ? 'warning' : 'plain'}
        actions={
          stale ? (
            <>
              {unchecked ? (
                <Button
                  variant="tint"
                  size="2xs"
                  disabled={busy || checking}
                  onClick={() => void c.edit.checkParts()}
                  title="Read the edited values on the server. Nothing is written."
                  data-testid="redis-draft-check-parts"
                >
                  {checking ? 'Checking…' : 'Check them'}
                </Button>
              ) : null}
              {/* Once the read after the conflict is done, so the grid shows the new values. */}
              {canKeep ? (
                <Button
                  variant="tint"
                  size="2xs"
                  disabled={busy}
                  onClick={() => c.edit.keepMine()}
                  title="Use the new values as the starting point. Nothing is written until you click Apply."
                  data-testid="redis-draft-keep"
                >
                  Keep my changes
                </Button>
              ) : null}
              <Button variant="ghost" size="2xs" onClick={c.edit.copyDraft}>
                Copy draft
              </Button>
              {/* The reads of the key, after an Apply that may have run. */}
              {stale === 'unknown' ? (
                <Button
                  variant="ghost"
                  size="2xs"
                  onClick={c.edit.checkKeys}
                  title={CHECK_KEYS_TITLE}
                  data-testid="redis-draft-check"
                >
                  <MdOpenInNew size={11} aria-hidden="true" />
                  Check key
                </Button>
              ) : null}
              {READ_AFTER_APPLY.has(stale) ? (
                <Button variant="ghost" size="2xs" disabled={busy} onClick={c.edit.discard}>
                  Discard
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="2xs"
                  disabled={busy}
                  onClick={c.edit.discardAndRefresh}
                >
                  Discard and Refresh
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="ghost" size="2xs" disabled={busy} onClick={c.edit.discard}>
                Discard
              </Button>
              <Button
                variant="primary"
                size="2xs"
                disabled={busy}
                onClick={() => void c.edit.apply()}
                data-testid="redis-draft-apply"
              >
                {busy ? 'Applying…' : `Apply ${count} ${count === 1 ? 'change' : 'changes'}`}
              </Button>
            </>
          )
        }
      >
        {/* In the warning colour and semibold, as the SQL draft strip's count. */}
        <span
          className="font-semibold"
          style={{ color: 'var(--color-warning)' }}
          title="Not written yet."
          data-testid="redis-draft-count"
        >
          {pending}
        </span>
      </ResultStrip>
      {why ? (
        <ResultStrip tone="warning" role="alert" data-testid="redis-draft-stale">
          <span className="min-w-0 break-words">{why}</span>
        </ResultStrip>
      ) : null}
      {checkFailed ? (
        <ResultStrip tone="error" role="alert" data-testid="redis-draft-check-failed">
          <span className="min-w-0 break-words">{checkFailed}</span>
        </ResultStrip>
      ) : null}
      {/* Before Apply: the last field or member goes, and Redis deletes the key. */}
      {lastPart && !stale ? (
        <ResultStrip tone="warning" data-testid="redis-draft-last-part">
          <span className="min-w-0 break-words">{lastPart}</span>
        </ResultStrip>
      ) : null}
      {/* The last rows of the band: the list closes it with its own bottom line. */}
      <ul
        className="flex flex-col py-1 border-b"
        style={{ borderColor: 'var(--color-border)' }}
        aria-label="Staged changes"
      >
        {lines.map((line) => (
          <li key={line.id} className="flex items-center gap-2 px-3 py-0.5 text-xs min-w-0">
            <span
              className="shrink-0 rounded px-1.5 text-11 font-medium leading-4"
              style={{
                color: KIND_LOOK[line.kind].color,
                backgroundColor: `color-mix(in srgb, ${KIND_LOOK[line.kind].color} 14%, transparent)`
              }}
            >
              {KIND_LOOK[line.kind].word}
            </span>
            <span className="flex min-w-0 flex-1" title={line.text}>
              <span className="truncate min-w-0">{line.change}</span>
              {line.now && <span className="shrink-0 whitespace-pre">{line.now}</span>}
            </span>
            <Button
              variant="ghost"
              size="2xs"
              disabled={busy}
              aria-label={`Undo: ${line.text}`}
              title={`Undo: ${line.text}`}
              onClick={() => c.edit.unstage(line.id)}
            >
              Undo
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
