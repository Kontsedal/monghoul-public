/**
 * The offer to scan a MongoDB database for its Database Map. When the sidebar opens a database,
 * this asks the sidecar (`databaseMap.offer`: never scanned, not declined, offers on) and shows a
 * tip with Scan and Not now. Scan opens the map in the background and scans with default options
 * (the footer row opens the tab; closing the tab stops it); nothing scans without the click. Not
 * now and the close button remember the answer; the tip's own timeout does not. Each database is
 * asked at most once per session, and again if the tip could not show.
 */

import { errorMessage } from '@renderer/data/mutations';
import { openDatabaseMapTab } from '@renderer/data/writes/tabs';
import type { AppDeps } from '@renderer/platform/deps';
import { DEFAULT_SCAN_OPTIONS } from '@shared/databaseMap/databaseMap';

export interface ScanOfferTarget {
  connectionId: string;
  dbName: string;
}

/** The tip's words, with the connection, because `shop` can be on Dev and on Prod. */
export const scanOfferText = (dbName: string, connectionName?: string) =>
  `Scan ${dbName}${connectionName ? ` on ${connectionName}` : ''} so query results link to the documents they reference?`;
export const SCAN_OFFER_DETAIL = 'It reads a sample and writes nothing.';

/** The databases asked about in this session. */
const asked = new Set<string>();

/** For tests: forget the databases this session asked about. */
export function resetScanOffers(): void {
  asked.clear();
}

type OfferDeps = Pick<AppDeps, 'trpc' | 'tips' | 'toast'>;

export async function offerMapScan(deps: OfferDeps, target: ScanOfferTarget): Promise<void> {
  const key = `${target.connectionId}\u0000${target.dbName}`;
  if (asked.has(key)) return;
  asked.add(key);
  let answer: { offer: boolean; connectionName?: string };
  try {
    answer = await deps.trpc.databaseMap.offer.query(target);
  } catch {
    // The offer is a hint: a failed ask shows nothing, and the next session asks again.
    return;
  }
  if (!answer.offer) return;
  const decline = () => {
    deps.trpc.databaseMap.declineOffer.mutate(target).catch(() => {});
  };
  const shown = deps.tips.offer({
    message: scanOfferText(target.dbName, answer.connectionName),
    detail: SCAN_OFFER_DETAIL,
    actions: [
      { label: 'Scan', run: () => void scan(deps, target) },
      { label: 'Not now', run: decline }
    ],
    onClose: decline
  });
  if (!shown) asked.delete(key);
}

/** Open the map behind the current tab, then scan there with the default options. */
async function scan(deps: OfferDeps, target: ScanOfferTarget): Promise<void> {
  // The tip can be old: a scan from the map, another window's Not now, or a deleted connection
  // since it showed. Ask again, so Scan never starts a second scan.
  try {
    if (!(await deps.trpc.databaseMap.offer.query(target)).offer) return;
  } catch {
    return;
  }
  let tabId: string;
  try {
    ({ id: tabId } = await openDatabaseMapTab(deps.trpc, {
      ...target,
      title: `Map: ${target.dbName}`,
      background: true
    }));
  } catch {
    // `openDatabaseMapTab` showed its own error.
    return;
  }
  try {
    await deps.trpc.databaseMap.startScan.mutate({ ...target, ...DEFAULT_SCAN_OPTIONS, tabId });
  } catch (error) {
    deps.toast.error('The scan did not start', { detail: errorMessage(error, 'Unknown error') });
  }
}
