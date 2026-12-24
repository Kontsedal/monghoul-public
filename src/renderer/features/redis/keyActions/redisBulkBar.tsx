/**
 * The key browser's bulk action bar over the key list, on the inspector band's rows
 * (`ResultStrip`), so the panels read as one surface. With two or more selected keys: the count,
 * Set TTL…, Delete… and Clear (one key uses the single-key actions). Set TTL… turns the row into a
 * form (number, unit, Set TTL, Cancel). A running count or run shows what it does with Stop; after
 * a run, its outcome, Scan if the list may be stale, and Dismiss. No row, no space.
 */
import { useValue } from '@kontsedal/olas-react';
import {
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import type { RedisTtlUnit } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { Button } from '@renderer/primitives/form/button';
import { useState } from 'react';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { RedisTtlField } from './redisTtlField';

/** The TTL form's values and its refusal. */
function BulkTtlForm({ c }: { c: RedisBrowserBridge }) {
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<RedisTtlUnit>('hours');
  const [error, setError] = useState<string | undefined>(undefined);
  const submit = async () => {
    const words = await c.bulk.setTtlSelected(amount, unit);
    setError(words ?? undefined);
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2 px-3 py-1.5 border-b shrink-0"
      style={{ borderColor: 'var(--color-border)' }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      data-testid="redis-bulk-ttl-form"
    >
      <RedisTtlField
        label={`TTL of ${c.selectedKeys.length.toLocaleString('en-US')} keys`}
        amount={amount}
        unit={unit}
        onAmount={(text) => {
          setAmount(text);
          setError(undefined);
        }}
        onUnit={setUnit}
        onEscape={c.bulk.closeTtl}
        error={error}
        autoFocus
      />
      <div className="flex gap-1.5 pb-px">
        <Button type="submit" variant="tint" size="xs" data-testid="redis-bulk-ttl-set">
          Set TTL
        </Button>
        <Button variant="ghost" size="xs" onClick={c.bulk.closeTtl}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function RedisBulkBar({ c }: { c: RedisBrowserBridge }) {
  const phase = useValue(c.bulk.phase);
  const outcome = useValue(c.bulk.outcome);
  const ttlOpen = useValue(c.bulk.ttlOpen);
  const count = c.selectedKeys.length;
  const off =
    c.write === 'allowed'
      ? null
      : c.write === 'read-only'
        ? READ_ONLY_EDIT_TEXT
        : UNKNOWN_WRITE_EDIT_TEXT;
  const offProps = (action: string) =>
    off === null ? {} : { disabled: true, title: `${action} is off. ${off}` };
  return (
    <div className="flex flex-col min-w-0 empty:hidden" data-testid="redis-bulk-bar">
      {phase.kind !== 'idle' ? (
        <ResultStrip
          data-testid="redis-bulk-running"
          actions={
            <Button variant="tint" size="2xs" onClick={c.bulk.stop} data-testid="redis-bulk-stop">
              Stop
            </Button>
          }
        >
          <span className="min-w-0 break-words">
            {phase.kind === 'counting'
              ? `Counting the keys that match ${phase.pattern}…`
              : phase.text}
          </span>
        </ResultStrip>
      ) : ttlOpen && count > 1 ? (
        <BulkTtlForm c={c} />
      ) : count > 1 ? (
        <ResultStrip
          data-testid="redis-bulk-selection"
          actions={
            <>
              <Button
                variant="ghost"
                size="2xs"
                onClick={c.bulk.openTtl}
                {...offProps('Set TTL')}
                data-testid="redis-bulk-ttl"
              >
                Set TTL…
              </Button>
              <Button
                variant="dangerGhost"
                size="2xs"
                onClick={() => void c.bulk.deleteSelected()}
                {...offProps('Delete')}
                data-testid="redis-bulk-delete"
              >
                Delete…
              </Button>
              <Button
                variant="ghost"
                size="2xs"
                onClick={c.selection.clear}
                title="Clear the selection (Escape)"
                data-testid="redis-bulk-clear"
              >
                Clear
              </Button>
            </>
          }
        >
          <span className="min-w-0 font-semibold text-foreground">
            {count.toLocaleString('en-US')} keys selected
          </span>
        </ResultStrip>
      ) : null}
      {outcome ? (
        <ResultStrip
          tone={outcome.tone}
          role={outcome.tone === 'success' ? 'status' : 'alert'}
          data-testid="redis-bulk-outcome"
          actions={
            <>
              {outcome.scan ? (
                <Button variant="ghost" size="2xs" onClick={c.startScan}>
                  Scan
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="2xs"
                onClick={c.bulk.dismiss}
                data-testid="redis-bulk-dismiss"
              >
                Dismiss
              </Button>
            </>
          }
        >
          <span className="min-w-0 break-words">{outcome.text}</span>
        </ResultStrip>
      ) : null}
    </div>
  );
}
