/**
 * The last Schema Analysis of each SQL table in this session. Nothing
 * is stored on disk: the sample's values are the user's data, and a SQL profile can keep rows off
 * disk. A window opened again on the same table shows the last answer and when it was made, and
 * Re-analyze replaces it. A restart forgets every answer.
 */

import type { CollectionSchema } from '@shared/connectionTypes';
import { clickhouseLocatorKeyText } from '@shared/providers/clickhouse/clickhouseLocator';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { sqliteLocatorKeyText } from '@shared/providers/sqlite/sqliteLocator';

/** Each answer with the profile revision it was made at. */
const answers = new Map<string, { revision: number; schema: CollectionSchema }>();

const keyOf = (connectionId: string, locator: BrowseLocator) =>
  `${connectionId}\u0000${
    locator.providerId === 'clickhouse'
      ? clickhouseLocatorKeyText(locator)
      : locator.providerId === 'sqlite'
        ? sqliteLocatorKeyText(locator)
        : postgresqlLocatorKey(locator)
  }`;

export const sqlSchemaMemory = {
  /**
   * The last answer for the table, made at the profile's current revision; an answer from before
   * an edit (which may point the profile at another server) is not shown.
   */
  get: (
    connectionId: string,
    locator: BrowseLocator,
    revision: number | undefined
  ): CollectionSchema | null => {
    const kept = answers.get(keyOf(connectionId, locator));
    return kept && revision !== undefined && kept.revision === revision ? kept.schema : null;
  },
  set: (
    connectionId: string,
    locator: BrowseLocator,
    revision: number,
    schema: CollectionSchema
  ): void => {
    answers.set(keyOf(connectionId, locator), { revision, schema });
  },
  /** For a test: every answer goes. */
  clear: (): void => answers.clear()
};
