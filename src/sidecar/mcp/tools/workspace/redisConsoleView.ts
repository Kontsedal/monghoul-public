/**
 * A Redis console as an assistant reads and edits it: each line that sends a credential is masked
 * in every tab body and search row, a search finds a console only by the text the assistant may
 * see, and an edit that sends a masked line back keeps the line the user typed. The stored text, the user's console and Copy keep the
 * typed text.
 */
import { COMMAND_TEXT_BYTES } from '@shared/providers/command/commandRequest';
import type { Tab, Workspace } from '@shared/types';
import {
  maskRedisCredentials,
  restoreRedisCredentials
} from '../../../providers/redis/run/redisRedaction';
import type { WorkspaceModel } from '../../../workspace/workspaceModel';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import { errorJson } from '../../approval/approvalGate';

/** The words of `workspace_update` on a key browser. */
const KEY_BROWSER_NO_TEXT =
  'A key browser has no text. To put a command in a console, call query_execute with presentation.mode tab.';

/**
 * A Redis tab with each console line that sends a credential masked, in the tab and in a search
 * row's `data` and `code`. Any other tab is as it is.
 */
export function withMaskedConsole<T>(tab: T): T {
  const record = tab as {
    type?: unknown;
    console?: { text?: unknown };
    data?: { console?: { text?: unknown } } | null;
    code?: unknown;
  };
  if (record.type !== 'redis') return tab;
  const masked = (console: { text?: unknown } | undefined) =>
    console && typeof console.text === 'string'
      ? { ...console, text: maskRedisCredentials(console.text) }
      : console;
  return {
    ...tab,
    ...(record.console ? { console: masked(record.console) } : {}),
    ...(record.data?.console
      ? { data: { ...record.data, console: masked(record.data.console) } }
      : {}),
    ...(typeof record.code === 'string' ? { code: maskRedisCredentials(record.code) } : {})
  } as T;
}

/** The workspace with each console's credential lines masked. */
export function withMaskedConsoles(workspace: Workspace): Workspace {
  return {
    ...workspace,
    tabs: Object.fromEntries(
      Object.entries(workspace.tabs).map(([id, tab]) => [id, withMaskedConsole(tab)])
    )
  };
}

/** SQLite's `LIKE '%query%'` with no escape: `%` is any text, `_` one character, any case. */
function likeMatches(value: string, query: string): boolean {
  const pattern = query
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(pattern, 'is').test(value);
}

/**
 * Whether a `tab_search` row stays in an assistant's answer. The repository
 * matches a console's typed text, so a match on a masked line would tell an assistant, one
 * character at a time, what the line holds. A Redis row stays only when its title or its masked
 * text matches too; any other row stays.
 */
export function searchMatchShown(
  row: { type: string; title: string; code: string | null },
  query: string | undefined
): boolean {
  if (row.type !== 'redis' || !query) return true;
  return likeMatches(row.title, query) || likeMatches(maskRedisCredentials(row.code ?? ''), query);
}

/**
 * `workspace_update` of a Redis console: the console's text save, by the revision it is
 * based on, which each window takes. A key browser has no text, a stale revision answers the
 * current text with its credential lines masked, and a text over 1 MiB writes nothing. A line
 * that is the masked form of a credential line of the console is that line again, so an edit of
 * the text an assistant read never writes the masks.
 */
export async function updateConsole(
  workspaceModel: WorkspaceModel,
  tab: Extract<Tab, { type: 'redis' }>,
  code: string,
  expectedRevision: number | undefined
): Promise<MCPToolResult> {
  if (tab.view !== 'console' || !tab.console) {
    return errorJson({ status: 'error', code: 'INVALID_REQUEST', error: KEY_BROWSER_NO_TEXT });
  }
  const text = restoreRedisCredentials(code, tab.console.text);
  if (Buffer.byteLength(text, 'utf8') > COMMAND_TEXT_BYTES) {
    return errorJson({
      status: 'error',
      code: 'INVALID_REQUEST',
      error: 'A console holds at most 1 MiB of text. Nothing was written.'
    });
  }
  const answer = await workspaceModel.redisTabs.saveConsole(
    tab.id,
    expectedRevision ?? tab.console.requestRevision,
    text
  );
  if (answer.status === 'conflict') {
    return errorJson({
      status: 'error',
      code: 'REQUEST_CONFLICT',
      revision: answer.requestRevision,
      currentCode: maskRedisCredentials(answer.text),
      message: 'The console changed after the revision this edit is based on. Nothing was written.'
    });
  }
  return jsonAnswer({ updated: true, revision: answer.requestRevision });
}
