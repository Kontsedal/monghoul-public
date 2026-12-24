/**
 * The band of a draft's pending changes over a result: the count, the stale state, Copy
 * draft and Discard, and the engine's own controls (Review and Apply). It takes plain props, so
 * the SQL grid's draft (`providerEditParts.tsx`) and a MongoDB result's draft draw the same band
 * with their own counts and handlers.
 */
import { Button } from '@renderer/primitives/form/button';
import type { ReactNode } from 'react';
import { ResultStrip } from '../resultArea/resultStrip';

export function PendingChangesStrip({
  count,
  title,
  busy = false,
  busyText,
  staleText,
  onCopy,
  onDiscard,
  details,
  trailing,
  controls
}: {
  count: number;
  /** The count's title: what reads the draft, and what reads the values as read. */
  title: string;
  /** A review or an apply runs: Discard waits. */
  busy?: boolean;
  /** Why Discard waits, as its title. */
  busyText?: string;
  /** The draft cannot be applied, and why: shown in the error colour. */
  staleText?: string;
  /** Copy draft, when the draft offers its changes as text. */
  onCopy?: () => void;
  onDiscard: () => void;
  /** More facts after the count, such as the new rows. */
  details?: ReactNode;
  /** After the stale text, such as Reload rows. */
  trailing?: ReactNode;
  /** The engine's controls after Discard, such as Review and Apply. */
  controls?: ReactNode;
}) {
  return (
    <ResultStrip
      data-testid="draft-strip"
      actions={
        <>
          {onCopy && (
            <Button size="2xs" variant="ghost" onClick={onCopy} data-testid="draft-copy">
              Copy draft
            </Button>
          )}
          <Button
            size="2xs"
            variant="ghost"
            onClick={onDiscard}
            disabled={busy}
            title={busy ? busyText : undefined}
            data-testid="draft-discard"
          >
            Discard
          </Button>
          {controls}
        </>
      }
    >
      <span className="font-semibold" style={{ color: 'var(--color-warning)' }} title={title}>
        {count} pending {count === 1 ? 'change' : 'changes'}
      </span>
      {details}
      {staleText && <span style={{ color: 'var(--color-error)' }}>{staleText}</span>}
      {trailing}
    </ResultStrip>
  );
}
