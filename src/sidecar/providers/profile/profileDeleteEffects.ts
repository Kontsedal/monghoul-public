/**
 * What a profile delete, an edit and a create do besides the profile's clients:
 * the effects `ProviderProfilesService` calls. `profileGates.ts` builds them from the runtime.
 */
import type { AtomicEvent } from '../../../shared/events';
import type { DrizzleTransaction } from '../../platform/storage/database';

/** What a profile delete stops, closes and tells besides the profile's clients. */
export interface ProfileDeleteEffects {
  /**
   * Marks the profile deleted in the operations registry and the query pool: every running
   * operation of it is cancelled, tab-less ones and workers included, one that registers
   * later is cancelled when it registers, and the pool opens no client for it. Returns how many
   * operations were running.
   */
  closeProfile(connectionId: string): number;
  /** Undoes `closeProfile` when the delete's transaction fails. */
  reopenProfile(connectionId: string): void;
  /**
   * A disconnect: cancels the profile's running work before the next run can
   * start. Returns how many operations were running.
   */
  stopWork(connectionId: string): number;
  /**
   * An edit that changed the profile's client, at `revision`: the pool refuses a
   * caller that read an older revision, and the profile's running work is cancelled. Returns how
   * many operations were running.
   */
  endConfiguration(connectionId: string, revision: number): number;
  /**
   * An edit that made write protection stricter, at `revision`: stops the
   * profile's running queries, scripts, explains and previews, which ran under the old setting,
   * and one that read an older revision and registers later. Returns how many were running.
   */
  stopQueries(connectionId: string, revision: number): number;
  /**
   * Closes the profile's open monitor, user-management and map tabs, in a panel or detached.
   * Its query tabs stay open with the connection unavailable, and no closed tab
   * is purged.
   */
  closeTabs(connectionId: string): Promise<void>;
  /**
   * Rejects every pending assistant request that targets the profile, tab-bound or not, in every
   * window.
   */
  rejectApprovals(connectionId: string): Promise<void>;
  /** Drops the kept run results of the profile. */
  forgetResults(connectionId: string): void;
  /** Sends an event to every window. */
  broadcast(event: AtomicEvent): void;
  /**
   * Inside the edit's transaction, when the edit changed the server identity: the profile's
   * catalog listings become `unverified`.
   */
  markListingsUnverified(tx: DrizzleTransaction, connectionId: string): void;
  /**
   * Inside the delete's transaction, before the row goes: the profile's sidebar node, its pins'
   * nodes and its saved expansion IDs go.
   */
  removeSidebarState(tx: DrizzleTransaction, connectionId: string): void;
  /**
   * Inside the create's transaction: the profile's sidebar node, at the end of the connections
   * section's root.
   */
  addSidebarNode(tx: DrizzleTransaction, connectionId: string): void;
}
