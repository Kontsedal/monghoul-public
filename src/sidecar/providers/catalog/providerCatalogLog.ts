/**
 * The catalog log rows: one `catalog` row for a listing's first
 * page that reads the server, for an explicit refresh, and for a details read the Details window
 * asks for. A later page, a cache read, a hover card and the editor's completion write none.
 *
 * - The row is the user's, from the sidebar: the sidebar's tree and the Details window ask for
 *   these reads. Its target is the saved profile with the object, never an endpoint.
 * - It goes through the attempt recorder, so its error has a stage and a code, and the message
 *   hides the profile's secrets. A failed log write changes no answer.
 */
import type { ActivityNativeTarget } from '@shared/activity';
import { nanoid } from 'nanoid';
import { withAttemptScope } from '../../operations/attemptScope';
import type {
  AttemptSecret,
  CatalogAction,
  ConnectionAttemptLog
} from '../../operations/connectionAttempts';

/** What a catalog row needs from the router: the recorder and the profile's name. */
export interface CatalogLogDeps {
  attempts?: Pick<ConnectionAttemptLog, 'begin'>;
  profiles(): Promise<{ id: string; providerId: string; name?: string; configRevision?: number }[]>;
  /** What the profile's driver messages can echo, for the row's error. */
  catalogSecrets?(connectionId: string): Promise<AttemptSecret[]>;
}

/** One catalog read's row facts. */
export interface CatalogRowInput {
  providerId: string;
  connectionId: string;
  action: CatalogAction;
  /** The object or the parent the read names, when the engine has a native locator. */
  native?: ActivityNativeTarget;
  /**
   * The failure a read answers in its value and does not throw, such as a page's `listingError`.
   * The row then ends `error` and the value still goes to the caller.
   */
  failureOf?: (value: unknown) => string | undefined;
}

/** A page's own failure text: SQLite, PostgreSQL and ClickHouse pages carry `listingError`. */
export const listingErrorOf = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && 'listingError' in value
    ? ((value as { listingError?: string }).listingError ?? undefined)
    : undefined;

/** The native target of a PostgreSQL or ClickHouse locator. */
export function sqlNativeOf(
  providerId: 'postgresql' | 'clickhouse',
  locator: unknown
): ActivityNativeTarget {
  return { providerId, locator } as ActivityNativeTarget;
}

/** Runs `read` as one catalog row; with no recorder it only runs. */
export async function loggedCatalog<T>(
  deps: CatalogLogDeps,
  input: CatalogRowInput,
  signal: AbortSignal | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (!deps.attempts) return read();
  const profile = (await deps.profiles()).find((row) => row.id === input.connectionId);
  const secrets = (await deps.catalogSecrets?.(input.connectionId)) ?? [];
  const operationId = `catalog:${input.connectionId}:${nanoid()}`;
  const row = deps.attempts.begin(
    {
      operationId,
      providerId: input.providerId,
      category: 'catalog',
      action: input.action,
      connectionId: input.connectionId,
      target: {
        kind: 'saved',
        version: 1,
        profileId: input.connectionId,
        ...(profile?.configRevision === undefined
          ? {}
          : { configRevision: profile.configRevision }),
        label: profile?.name ?? input.connectionId,
        ...(input.native ? { native: input.native } : {})
      },
      origin: 'user',
      source: 'sidebar',
      secrets
    },
    signal
  );
  let value: T;
  try {
    // An open the read starts is a child of this row, the user's from the sidebar.
    value = await withAttemptScope(
      { parentOperationId: operationId, origin: 'user', source: 'sidebar' },
      read
    );
  } catch (error) {
    await row.fail(error);
    throw error;
  }
  const failure = input.failureOf?.(value);
  if (failure) await row.fail(new Error(failure));
  else await row.succeed();
  return value;
}
