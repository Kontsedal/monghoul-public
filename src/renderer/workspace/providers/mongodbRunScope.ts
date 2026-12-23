/** What a MongoDB query tab's Run sends: the part of the code, and the confirm of a protected write. */
import {
  editorSelectedCode,
  holdsCode,
  SELECTION_MISMATCH_TEXT,
  SEVERAL_SELECTIONS_TEXT,
  type SelectedCode
} from '@shared/query/querySelection';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { checkWriteProtection } from '@shared/writeProtection';
import { collectionNameFromCode } from '../queryCollectionTarget';
import type { RunConnection, RunEnv, RunRequest } from './runSubmissions.types';
import { NO_CODE_SELECTED, QUERY_CHANGED } from './runWords';
import { PROTECTED_WRITE_CONFIRM } from './sql/sqlWriteConfirm';

/** The part a Run takes, or `null` for all; auto-run and the builder run it all. */
export function selectionOf(
  env: Pick<RunEnv, 'querySelection'>,
  tab: QueryTab,
  request: RunRequest,
  code: string
): SelectedCode | null {
  if (request.origin === 'autoRun') return null;
  // A repeat runs what the result ran, in any mode: the builder keeps the code.
  if (request.repeat) {
    const ran = tab.result?.selection;
    if (!ran) return null;
    // Never the whole code in place of a part: a script can hold a write the part did not.
    if (code.slice(ran.startUtf16, ran.endUtf16) !== ran.text) throw new Error(QUERY_CHANGED);
    return ran;
  }
  if (tab.editorMode === 'builder') return null;
  const selected = editorSelectedCode(code, env.querySelection?.(tab.id));
  if (selected === 'mismatch') throw new Error(SELECTION_MISMATCH_TEXT);
  if (selected === 'several') throw new Error(SEVERAL_SELECTIONS_TEXT);
  if (selected && !holdsCode(selected.text)) throw new Error(NO_CODE_SELECTED);
  return selected;
}

/** The confirm for a write to a protected scope, and the digest of what it showed. */
export async function confirmWrite(
  env: Pick<RunEnv, 'confirm'>,
  connection: RunConnection,
  tab: QueryTab,
  code: string
): Promise<{ digest: string } | null | undefined> {
  const operations = checkWriteProtection(connection.writeProtection, tab.dbName, code);
  if (operations.length === 0) return undefined;
  const confirmed = await env.confirm({
    ...PROTECTED_WRITE_CONFIRM,
    // Drawn by `ConfirmProvider` as a labelled strip, not written into the sentence.
    protection: {
      connectionName: connection.name,
      dbName: tab.dbName,
      collectionName: collectionNameFromCode(code),
      operations
    }
  });
  if (!confirmed) return null;
  return {
    digest: await writeConfirmationDigest({
      connectionId: connection.id,
      configRevision: connection.configRevision ?? 1,
      database: tab.dbName,
      code
    })
  };
}
