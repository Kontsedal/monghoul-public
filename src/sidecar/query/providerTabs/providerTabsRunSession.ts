/** The transaction a Run opens or finds in its tab. */
import type { SqlRun } from '../../providers/sql/run/sqlProviders';

/** A Run that a transaction of its tab overtook while it was planned. */
export const SESSION_OPENED_TEXT =
  'A transaction opened in this tab while this Run started, so it did not run. Run it again.';

/** Roll back an empty transaction this route opened for a refused run. Never throws. */
export function closeEmpty(run: SqlRun, tabId: string): void {
  const snapshot = run.session?.snapshot(tabId);
  if (snapshot?.state !== 'open' || snapshot.wrote || snapshot.busy) return;
  void run.session?.rollback(tabId).catch(() => {});
}
