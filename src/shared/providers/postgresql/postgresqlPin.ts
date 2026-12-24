/**
 * A PostgreSQL pin as `providerCatalog.listPins` answers it. A
 * MongoDB pin keeps its own shape; the route answers both.
 */
import type { PostgresqlLocator } from './postgresqlLocator';

export interface PostgresqlPin {
  /** `pp:` and the hash of the profile and the locator key. */
  id: string;
  connectionId: string;
  providerId: 'postgresql';
  locator: PostgresqlLocator;
  /** The schema and the object, as the pin shows it. */
  displayName: string;
  pinnedAt: string;
  /**
   * `available`: the cache of the current revision holds the object. `unavailable`: a listing
   * marked it stale, so the object is gone or renamed ("Resource unavailable"). `unknown`: no
   * listing of the current revision saw its parent.
   */
  state: 'available' | 'unavailable' | 'unknown';
}
