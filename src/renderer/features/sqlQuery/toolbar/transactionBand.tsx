import { useValue } from '@kontsedal/olas-react';
import {
  type ProviderSession,
  TRANSACTION_TEXT,
  transactionText
} from '@renderer/features/sqlQuery/providerQuery.session';
import { Button } from '@renderer/primitives/form/button';
import { ResultStrip } from '../resultArea/resultStrip';

/**
 * The band under a SQL draft's toolbar while its Manual-commit transaction is open:
 * what the transaction changed, Roll back and Commit. It is the transaction's one mark,
 * and it appears only while one is open. Both buttons wait while a statement of it runs or an
 * action is on the wire.
 */
export function TransactionBand({
  session,
  running = false
}: {
  session: ProviderSession;
  /** A run of the tab is on, such as Run all between two statements. */
  running?: boolean;
}) {
  const open = useValue(session.open);
  const wrote = useValue(session.wrote);
  const affectedRows = useValue(session.affectedRows);
  const busy = useValue(session.busy);
  const pending = useValue(session.pending);
  if (!open) return null;
  const off = busy || pending || running;
  return (
    <ResultStrip
      tone={wrote ? 'warning' : 'plain'}
      data-testid="query-transaction-band"
      actions={
        <>
          <Button
            size="2xs"
            variant="ghost"
            onClick={() => void session.rollback()}
            disabled={off}
            title={busy ? TRANSACTION_TEXT.busyTitle : TRANSACTION_TEXT.rollbackTitle}
            data-testid="query-session-rollback"
          >
            {TRANSACTION_TEXT.rollback}
          </Button>
          <Button
            size="2xs"
            variant="tint"
            onClick={() => void session.commit()}
            disabled={off}
            title={busy ? TRANSACTION_TEXT.busyTitle : TRANSACTION_TEXT.commitTitle}
            data-testid="query-session-commit"
          >
            {TRANSACTION_TEXT.commit}
          </Button>
        </>
      }
    >
      <span className="min-w-0">{transactionText(wrote, affectedRows)}</span>
    </ResultStrip>
  );
}
