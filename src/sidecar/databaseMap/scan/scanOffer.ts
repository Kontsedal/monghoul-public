/**
 * The offer to scan a MongoDB database for its Database Map. The sidecar decides whether
 * to offer, and the renderer only shows the toast: a database is offered once it is not a system
 * database, has no scan row and no relationship a person added, no scan runs on it, the user did
 * not answer Not now for it, and the offers are on.
 *
 * The flags live in the key-value store and belong to the Database Map, as its hidden findings
 * do (`system.ts`): one key per declined database, which needs no migration stage, and one key
 * for the switch. A key of a deleted connection stays, and nothing reads it again, because a
 * profile's id is never reused.
 */
import { SYSTEM_DATABASES } from '../../connections/connectionsModel';

export const OFFERS_OFF_KEY = 'databaseMap.offersOff';

const declinedKey = (connectionId: string, dbName: string) =>
  `databaseMap.offerDeclined:${connectionId}:${dbName}`;

export interface ScanOfferDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  /** The newest scan row of a database, or null when it was never scanned. */
  latestScan(connectionId: string, dbName: string): Promise<unknown | null>;
  /** The relationships of a database, a hand-added one included. */
  listRelationships(connectionId: string, dbName: string): Promise<readonly unknown[]>;
  isScanning(connectionId: string, dbName: string): boolean;
}

export interface ScanOffers {
  /** Whether to offer a scan of this MongoDB database now. */
  offerFor(connectionId: string, dbName: string): Promise<boolean>;
  /** Not now, or the toast's close button: never offered again for this database. */
  decline(connectionId: string, dbName: string): void;
  offersOff(): boolean;
  setOffersOff(off: boolean): void;
}

export function createScanOffers(deps: ScanOfferDeps): ScanOffers {
  const offersOff = () => deps.kv.get(OFFERS_OFF_KEY) === 'true';
  return {
    async offerFor(connectionId, dbName) {
      // `admin`, `config` and `local` hold the server's own data, the oplog included.
      if (SYSTEM_DATABASES.includes(dbName)) return false;
      if (offersOff()) return false;
      if (deps.kv.get(declinedKey(connectionId, dbName)) !== null) return false;
      if (deps.isScanning(connectionId, dbName)) return false;
      if ((await deps.latestScan(connectionId, dbName)) !== null) return false;
      // A map with a relationship a person added is a map already.
      return (await deps.listRelationships(connectionId, dbName)).length === 0;
    },
    decline(connectionId, dbName) {
      deps.kv.set(declinedKey(connectionId, dbName), 'true');
    },
    offersOff,
    setOffersOff(off) {
      deps.kv.set(OFFERS_OFF_KEY, off ? 'true' : 'false');
    }
  };
}
