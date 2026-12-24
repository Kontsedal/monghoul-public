/**
 * The open of a MongoDB client other than the pool's:
 * the catalog, admin and monitoring clients. A successful open writes no row, because these
 * clients open often and the pool's row already tells the user the connection works. A failed
 * open writes one `connection.open` row from the `system` origin and the `background` source,
 * so the Failed connections view shows it.
 *
 * An abort and a missing password write none: neither one reached the server.
 */
import type { ConnectionData } from '../../../connections/connectionsModel';
import { type ConnectionAttemptLog, openAttemptOf } from '../../../operations/connectionAttempts';
import { mongoOpenSecrets } from './connectionPool';

export async function failureOnlyOpen<T>(
  attempts: Pick<ConnectionAttemptLog, 'begin'> | undefined,
  connection: ConnectionData,
  signal: AbortSignal | undefined,
  open: () => Promise<T>
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    const unsent =
      signal?.aborted === true ||
      (error instanceof Error &&
        (error.name === 'AbortError' ||
          error.name === 'PasswordRequiredError' ||
          // A client that may not sign in sent no credential: no row for each monitor poll.
          error.name === 'OidcSignInRequiredError'));
    if (attempts && !unsent) {
      const row = attempts.begin({
        ...openAttemptOf({
          providerId: 'mongodb',
          connectionId: connection.id,
          label: connection.name,
          configRevision: connection.configRevision,
          secrets: mongoOpenSecrets(connection)
        }),
        origin: 'system',
        source: 'background'
      });
      // The caller does not wait for the row to end.
      void row.fail(error);
    }
    throw error;
  }
}
