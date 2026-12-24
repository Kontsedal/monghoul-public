/**
 * A SQL tree row's Drop, Clear All Rows or Rename: the
 * sidecar builds and reviews the statement (`providerActions.prepare`), MongoDB's confirm asks with
 * SQL nouns and shows the statement, and only a yes runs it (`execute`) with the review's token. A
 * rename is not destructive, so it asks only on a write-protected connection, as MongoDB's Rename
 * Anyway. A refusal of the prepare (a read-only profile, a build with no SQL write, a bad name) is
 * a toast, with no confirm. The tree reloads on the catalog event the write sends.
 */

import { errorMessage } from '@renderer/data/mutations';
import type { AppDeps } from '@renderer/platform/deps';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { type SqlTreeActionId, treeActionConfirmText } from '@shared/providers/sql/sqlTreeAction';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { nanoid } from 'nanoid';
import { sqlWriteProtection } from './sqlWriteConfirm';

/** What a tree row names: its profile, the action and the object, and a rename's new name. */
export interface SqlTreeActionRequest {
  connectionId: string;
  action: SqlTreeActionId;
  /** A PostgreSQL object, a ClickHouse one, or a SQLite one. */
  locator: SqlTreeLocator;
  newName?: string;
}

/** An object a tree action names. */
export type SqlTreeLocator = PostgresqlLocator | ClickhouseLocator | SqliteLocator;

/** `schema.name`, or the schema's name; ClickHouse's `database.name`; SQLite's name. */
function shownNameOf(locator: SqlTreeLocator): string {
  if (locator.providerId === 'sqlite') return locator.name;
  if (locator.kind === 'database') return locator.database;
  if (locator.providerId === 'clickhouse') return `${locator.database}.${locator.name}`;
  return 'name' in locator ? `${locator.schema}.${locator.name}` : locator.schema;
}

/** The toasts of an action's end. */
function endTexts(request: SqlTreeActionRequest, shownName: string) {
  if (request.action === 'truncate') {
    return { failed: 'Could not clear the table', done: `Cleared ${shownName}` };
  }
  if (request.action === 'rename') {
    return {
      failed: `Could not rename ${shownName}`,
      done: `Renamed ${shownName} to ${request.newName ?? ''}`
    };
  }
  return { failed: `Could not drop ${shownName}`, done: `Dropped ${shownName}` };
}

/** Runs the action after the user's yes; answers whether it ran. */
export async function runSqlTreeAction(
  deps: Pick<AppDeps, 'trpc' | 'confirm' | 'toast'>,
  request: SqlTreeActionRequest
): Promise<boolean> {
  let review: Awaited<ReturnType<typeof deps.trpc.providerActions.prepare.mutate>>;
  try {
    review = await deps.trpc.providerActions.prepare.mutate(request);
  } catch (error) {
    deps.toast.error('Could not prepare the change', {
      detail: errorMessage(error, 'Unknown error')
    });
    return false;
  }
  const shownName = shownNameOf(request.locator);
  const texts = endTexts(request, shownName);
  if (request.action !== 'rename' || review.writeProtected) {
    const confirmed = await deps.confirm.ask({
      ...treeActionConfirmText(request.action, {
        kind: request.locator.kind,
        shownName,
        database: review.database,
        connectionName: review.connectionName,
        ...(request.newName === undefined ? {} : { newName: request.newName })
      }),
      cancelLabel: 'Cancel',
      variant: 'danger',
      protection: sqlWriteProtection(review)
    });
    if (!confirmed) return false;
  }
  try {
    const answer = await deps.trpc.providerActions.execute.mutate({
      ...request,
      operationId: nanoid(),
      writeReviewToken: review.token
    });
    if (answer.status !== 'success') {
      deps.toast.error(texts.failed, {
        detail: answer.message ?? `The change ended as ${answer.status}.`
      });
      return false;
    }
    deps.toast.success(texts.done);
    return true;
  } catch (error) {
    deps.toast.error(texts.failed, { detail: errorMessage(error, 'Unknown error') });
    return false;
  }
}
