/**
 * A profile delete's local state, in one transaction.
 *
 * The row goes with its favorites choice in one synchronous transaction, so a failure leaves the
 * profile and every favorite as they were. The foreign keys do the rest: the cached
 * databases, collections and indexes, the pins, the schema curation and the map rows are deleted
 * (CASCADE), and a favorite that is still on the profile loses its connection (SET NULL). The
 * stored OIDC sign-in in `kv` has no foreign key, so `deleteProfileRows` deletes it in the same
 * transaction. Runtime cleanup (operations, clients, tunnels, session passwords) is the profile
 * service's, outside the transaction.
 */

import type { FavoritesChoice } from '@shared/providers/mongodb/mongoProfileInput';
import { eq } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import { forgetStoredSignInIn } from '../providers/mongodb/auth/oidc/oidcStoredSignIns';
import { ProfileNotFoundError } from '../providers/providerUnavailable';

/** The favorites of a delete cannot move to the profile it names. Names no value. */
export class FavoritesTargetError extends Error {
  constructor(reason: 'missing' | 'same profile' | 'other provider') {
    const text = {
      missing: 'The connection to move the favorites to does not exist.',
      'same profile': 'The favorites cannot move to the connection that is deleted.',
      'other provider': 'The favorites can move only to a connection of the same provider.'
    }[reason];
    super(text);
    this.name = 'FavoritesTargetError';
  }
}

/** How many favorites the delete kept with no connection, and how many it moved. */
export interface ProfileDeleteResult {
  favoritesKept: number;
  favoritesMoved: number;
}

type Transaction = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

/**
 * Throws unless the delete of `id` with this favorites choice can run: the row exists, its provider
 * is registered (`assertRegistered`, as every codec write does), and a move names another
 * profile of the same provider. Returns the row's name and provider. Reads only.
 */
export function checkProfileDelete(
  tx: Transaction,
  id: string,
  favorites: FavoritesChoice,
  assertRegistered: (row: { id: string; providerId: string }) => void
): { name: string; providerId: string } {
  const row = tx
    .select({
      id: schema.connections.id,
      name: schema.connections.name,
      providerId: schema.connections.providerId
    })
    .from(schema.connections)
    .where(eq(schema.connections.id, id))
    .get();
  if (!row) throw new ProfileNotFoundError(id);
  assertRegistered(row);
  if (favorites === 'keep') return row;

  if (favorites.moveTo === id) throw new FavoritesTargetError('same profile');
  const target = tx
    .select({ providerId: schema.connections.providerId })
    .from(schema.connections)
    .where(eq(schema.connections.id, favorites.moveTo))
    .get();
  if (!target) throw new FavoritesTargetError('missing');
  if (target.providerId !== row.providerId) throw new FavoritesTargetError('other provider');
  return row;
}

/**
 * Deletes the profile row `id` inside `tx`, after the checks above and the favorites choice. A
 * kept favorite gets the profile's name in `former_connection_name`, so the list can say "was
 * Prod"; a moved one gets the target's ID and no former name. `beforeDelete` runs in the same
 * transaction, after the checks and before the row and its children go.
 */
export function deleteProfileRows(
  tx: Transaction,
  id: string,
  favorites: FavoritesChoice,
  assertRegistered: (row: { id: string; providerId: string }) => void,
  beforeDelete?: (tx: Transaction, id: string) => void
): ProfileDeleteResult {
  const row = checkProfileDelete(tx, id, favorites, assertRegistered);
  const onProfile = eq(schema.favoriteQueries.connectionId, id);
  const result: ProfileDeleteResult = { favoritesKept: 0, favoritesMoved: 0 };
  if (favorites === 'keep') {
    result.favoritesKept = tx
      .update(schema.favoriteQueries)
      .set({ formerConnectionName: row.name })
      .where(onProfile)
      .returning({ id: schema.favoriteQueries.id })
      .all().length;
  } else {
    result.favoritesMoved = tx
      .update(schema.favoriteQueries)
      .set({ connectionId: favorites.moveTo, formerConnectionName: null })
      .where(onProfile)
      .returning({ id: schema.favoriteQueries.id })
      .all().length;
  }

  beforeDelete?.(tx, id);
  // The kv row has no foreign key, so the stored OIDC sign-in goes here, with the row.
  forgetStoredSignInIn(tx, id);
  tx.delete(schema.connections).where(eq(schema.connections.id, id)).run();
  return result;
}
