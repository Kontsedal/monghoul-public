/**
 * What an approval card says, per tool: a title, a consequence and a button verb. Copy only:
 * `toolRisk.ts` alone decides risk. It reads the redacted `argsPreview`, never raw arguments.
 */

import type { MCPApprovalPresentation } from '@shared/mcp/mcpApprovals';
import type { SqlResultClass } from '@shared/providers/sql/sqlResult';
import { isToolName, type ToolName } from './toolNames';

export interface ToolPresenterInput {
  /** The redacted preview the card shows, so a title never contradicts the args list. */
  args: Record<string, unknown>;
  /** The connection's display name, already resolved by the gate. Absent when it names none. */
  connectionName?: string;
  dbName?: string;
  /** The subject's name via `toolSubjects.ts`, or `undefined`; presenters must work without it. */
  subject?: string;
  /** A SQL statement's class and command; absent for MongoDB. */
  statement?: { statementClass: SqlResultClass; command: string };
}

/** The words of a SQL statement's class in a title. */
const STATEMENT_WORDS: Record<SqlResultClass, string> = {
  read: 'a read',
  dml: 'a write',
  ddl: 'a schema change'
};

/** `a write (UPDATE)` for a SQL statement, else `a query`. */
function queryWords(input: ToolPresenterInput): string {
  const statement = input.statement;
  if (statement === undefined) return 'a query';
  const command = statement.command.trim();
  const words = STATEMENT_WORDS[statement.statementClass];
  return command === '' ? words : `${words} (${command})`;
}

/** A fixed string, or one built from the call. */
type Copy = string | ((input: ToolPresenterInput) => string);

interface ToolPresenter {
  title: Copy;
  consequence: Copy;
  /** A function for a merged tool whose action depends on an argument. */
  verb: Copy;
}

/** A verbatim string argument; `[redacted]` counts as absent. */
function text(input: ToolPresenterInput, key: string): string | undefined {
  const value = input.args[key];
  if (typeof value !== 'string') return undefined;
  return value === '' || value === '[redacted]' ? undefined : value;
}

/** `collection 'orders'`, or `a collection`; `fallback` must not start with `a`. */
function subject(value: string | undefined, noun: string, fallback = `a ${noun}`): string {
  return value === undefined ? fallback : `${noun} '${value}'`;
}

/** `Delete custom theme 'Midnight'`, or the fallback when the id did not resolve. */
function named(input: ToolPresenterInput, withName: string, fallback: string): string {
  return input.subject === undefined ? fallback : `${withName} '${input.subject}'`;
}

/** `Production / billing`, `Production`, or nothing. The card shows this on its own row too. */
function where(input: ToolPresenterInput): string {
  return [input.connectionName, input.dbName].filter(Boolean).join(' / ');
}

/** What `mongodb_map_set_verdict` is about to do, by its `action`. */
const VERDICT_TITLE: Record<string, string> = {
  confirm: 'Confirm a relationship on the Database Map',
  dismiss: 'Dismiss a relationship on the Database Map',
  clear: 'Clear a verdict on the Database Map',
  add: 'Add a relationship to the Database Map'
};

/** ` on Production / billing`, or an empty string. Prefixed here so callers can just append. */
function onWhere(input: ToolPresenterInput): string {
  const target = where(input);
  return target === '' ? '' : ` on ${target}`;
}

const WORKSPACE_ONLY = 'Layout only — nothing in your databases changes.';

const TOOL_PRESENTERS: Partial<Record<ToolName, ToolPresenter>> = {
  // `destructive` stays in `toolRisk.ts`; the copy does not call every query destructive.
  query_execute: {
    // A SQL statement's class and command, as `Run a write (UPDATE) on ...`.
    title: (input) => `Run ${queryWords(input)}${onWhere(input)}`,
    consequence:
      'Runs code with database access. Open the tab to read it first — you can edit it, and your version is what runs.',
    verb: 'Approve & Run'
  },
  profile_delete: {
    title: (input) => `Delete ${subject(input.connectionName, 'saved connection')}`,
    consequence: (input) =>
      text(input, 'moveToConnectionId') === undefined
        ? 'Removes it from Monghoul, with the credentials saved against it. The database it points at is not touched.'
        : 'Removes it from Monghoul, with the credentials saved against it, and moves its saved queries to another connection. The database it points at is not touched.',
    verb: 'Delete connection'
  },
  favorite_remove: {
    title: (input) => named(input, 'Delete saved query', 'Delete a saved query'),
    consequence: 'Removes it from your saved queries. There is no undo for one.',
    verb: 'Delete query'
  },
  activity_clear: {
    title: 'Clear the operation log',
    consequence:
      'Deletes the recorded history of queries and their results. It cannot be restored.',
    verb: 'Clear history'
  },
  operation_cancel: {
    title: (input) => named(input, 'Cancel running task', 'Cancel a running background task'),
    consequence:
      'Stops it where it is. Whatever it already wrote stays written, and the rest is not resumed.',
    verb: 'Cancel task'
  },
  mongodb_collection_copy: {
    title: (input) =>
      `Copy ${subject(text(input, 'sourceCollectionName'), 'collection')}${onWhere(input)} into ${subject(text(input, 'targetCollectionName'), 'collection', 'another collection')}`,
    consequence:
      'Reads the source and writes its documents into the target, in the background. The source is not changed, and nothing in the target is deleted.',
    verb: 'Copy collection'
  },
  mongodb_database_copy: {
    title: (input) =>
      `Copy ${subject(input.dbName, 'database')} into ${subject(text(input, 'targetDbName'), 'database', 'another database')}`,
    consequence:
      'Reads every collection and index on the source and writes them to the target, in the background. The source is not changed, and nothing in the target is deleted.',
    verb: 'Copy database'
  },
  theme_delete: {
    title: (input) => named(input, 'Delete custom theme', 'Delete a custom theme'),
    consequence:
      'Removes it for good. If it is the theme in use, Monghoul falls back to the default one.',
    verb: 'Delete theme'
  },
  sidebar_node_remove: {
    title: (input) => named(input, 'Remove from the sidebar', 'Remove an item from the sidebar'),
    consequence:
      'Removes that one entry. Anything nested inside it moves up to the top level rather than going with it, and no database is touched.',
    verb: 'Remove item'
  },

  workspace_open: {
    title: (input) => `Open a query tab${onWhere(input)}`,
    consequence: 'Adds a tab with the assistant’s query in it. Nothing runs until you run it.',
    verb: 'Open tab'
  },
  workspace_update: {
    title: 'Replace the code in a query tab',
    consequence:
      'Overwrites what is in that tab’s editor, including anything you had typed there. Nothing runs.',
    verb: 'Replace code'
  },
  tab_open_markdown: {
    title: (input) => `Open ${subject(text(input, 'title'), 'notes tab')}`,
    consequence: 'Adds a markdown tab to the workspace. Nothing else changes.',
    verb: 'Open tab'
  },
  tab_restore: {
    title: 'Reopen a closed tab',
    consequence: 'Puts the tab back in the workspace with the code it had.',
    verb: 'Reopen tab'
  },
  tab_close: {
    title: (input) => named(input, 'Close tab', 'Close a tab'),
    consequence:
      'Closing keeps the tab and its code — it can be reopened from the closed-tab list afterwards.',
    verb: 'Close tab'
  },
  tab_clone: {
    title: (input) => named(input, 'Duplicate tab', 'Duplicate a tab'),
    consequence: 'Adds a copy beside the original. The original is untouched.',
    verb: 'Duplicate tab'
  },
  mongodb_map_open: {
    title: (input) => `Open the Database Map${onWhere(input)}`,
    consequence: 'Opens or focuses the map tab of that database. Nothing is scanned or written.',
    verb: 'Open map'
  },
  mongodb_map_set_verdict: {
    title: (input) =>
      `${VERDICT_TITLE[String(input.args['action'])] ?? 'Change a relationship'}${onWhere(input)}`,
    consequence:
      "Writes to Monghoul's Database Map only: the verdict, or a relationship it did not find. The map shows that an assistant made it, and you can undo it. Nothing in your databases changes.",
    verb: 'Save'
  },
  // PostgreSQL's map tools ask what MongoDB's ask.
  postgresql_map_open: {
    title: (input) => `Open the Database Map${onWhere(input)}`,
    consequence: 'Opens or focuses the map tab of that database. Nothing is checked or written.',
    verb: 'Open map'
  },
  postgresql_map_set_verdict: {
    title: (input) =>
      `${VERDICT_TITLE[String(input.args['action'])] ?? 'Change a relationship'}${onWhere(input)}`,
    consequence:
      "Writes to Monghoul's Database Map only: the verdict, or a line the map did not have. The map shows that an assistant made it, and you can undo it. Nothing in your databases changes.",
    verb: 'Save'
  },
  clickhouse_map_open: {
    title: (input) => `Open the Database Map${onWhere(input)}`,
    consequence: 'Opens or focuses the map tab of that database. Nothing is checked or written.',
    verb: 'Open map'
  },
  clickhouse_map_set_verdict: {
    title: (input) =>
      `${VERDICT_TITLE[String(input.args['action'])] ?? 'Change a relationship'}${onWhere(input)}`,
    consequence:
      "Writes to Monghoul's Database Map only: the verdict, or a line the map did not have. A confirmed line is what links a result's cell. The map shows that an assistant made it, and you can undo it. Nothing in your databases changes.",
    verb: 'Save'
  },
  sqlite_map_open: {
    title: (input) => `Open the Database Map${onWhere(input)}`,
    consequence: 'Opens or focuses the map tab of that SQLite file. Nothing is checked or written.',
    verb: 'Open map'
  },
  sqlite_map_set_verdict: {
    title: (input) =>
      `${VERDICT_TITLE[String(input.args['action'])] ?? 'Change a relationship'}${onWhere(input)}`,
    consequence:
      "Writes to Monghoul's Database Map only: the verdict, or a line the map did not have. The map shows that an assistant made it, and you can undo it. Nothing in your SQLite file changes.",
    verb: 'Save'
  },
  tab_activate: {
    title: 'Switch to another tab',
    consequence: 'Brings that tab to the front. Nothing is closed and nothing runs.',
    verb: 'Switch tab'
  },
  tab_reorder: {
    title: 'Reorder the tabs in a panel',
    consequence: `Moves tabs within their panel. ${WORKSPACE_ONLY}`,
    verb: 'Reorder tabs'
  },
  tab_set_split: {
    title: 'Resize a tab’s editor',
    consequence: `Changes how much of the tab the editor takes. ${WORKSPACE_ONLY}`,
    verb: 'Resize editor'
  },
  tab_set_fullscreen: {
    title: 'Expand or restore a tab’s results',
    consequence: `Changes how much room the result panel gets. ${WORKSPACE_ONLY}`,
    verb: 'Change view'
  },
  chart_set: {
    title: (input) => `Set ${subject(text(input, 'title'), 'chart', 'a tab’s chart')}`,
    consequence: 'Replaces the chart on that tab. Its query and results are unchanged.',
    verb: 'Save chart'
  },
  favorite_save: {
    title: (input) => `Save ${subject(text(input, 'name'), 'query')} to your favorites`,
    consequence: 'Adds it to your saved queries. Nothing runs.',
    verb: 'Save query'
  },

  // One tool for both: with `tabId` it moves that tab into the new panel.
  panel_split: {
    title: (input) =>
      text(input, 'tabId') === undefined
        ? 'Split a panel in two'
        : 'Split the panel and move a tab into it',
    consequence: (input) =>
      text(input, 'tabId') === undefined
        ? `Adds a second panel beside it. ${WORKSPACE_ONLY}`
        : `Rearranges the workspace so two tabs sit side by side. ${WORKSPACE_ONLY}`,
    verb: 'Split panel'
  },
  panel_move_tab: {
    title: 'Move a tab to another panel',
    consequence: `The tab changes panel. Nothing is closed. ${WORKSPACE_ONLY}`,
    verb: 'Move tab'
  },
  panel_remove: {
    title: 'Close a panel',
    consequence:
      'The panel’s tabs move to the main panel rather than closing with it, so no work is lost.',
    verb: 'Close panel'
  },
  panel_resize: {
    title: 'Resize the panels',
    consequence: `Changes how the width is divided between them. ${WORKSPACE_ONLY}`,
    verb: 'Resize panels'
  },
  window_detach: {
    title: 'Move a tab into its own window',
    consequence: `Opens a separate window for the tab, with its content unchanged. ${WORKSPACE_ONLY}`,
    verb: 'Detach tab'
  },
  window_reattach: {
    title: 'Bring a detached tab back',
    consequence: `Closes that tab’s separate window and returns it to the main one. ${WORKSPACE_ONLY}`,
    verb: 'Reattach tab'
  },
  window_set_bounds: {
    title: 'Move or resize a window',
    consequence: `Changes a window’s position and size on screen. ${WORKSPACE_ONLY}`,
    verb: 'Move window'
  },

  // It dials an address the caller composed, so the sentence says so.
  profile_test: {
    title: (input) => `Dial ${subject(text(input, 'name'), 'connection', 'a MongoDB server')}`,
    consequence:
      'Monghoul opens a connection to the address the assistant supplied and reports whether it answered. The address is hidden here because it can carry a password. Nothing is saved.',
    verb: 'Test connection'
  },
  profile_create: {
    title: (input) => `Save ${subject(text(input, 'name'), 'connection', 'a new connection')}`,
    consequence:
      'Adds it to your connection list with the credentials the assistant supplied. It is not dialled until something uses it.',
    verb: 'Save connection'
  },

  // One tool for both: `pinned` says which way.
  pin_set: {
    title: (input) =>
      input.args['pinned'] === false
        ? `Unpin ${subject(text(input, 'collectionName'), 'collection')}${onWhere(input)}`
        : `Pin ${subject(text(input, 'collectionName'), 'collection')}${onWhere(input)} to the sidebar`,
    consequence: (input) =>
      input.args['pinned'] === false
        ? 'Removes the sidebar shortcut. The collection itself is unchanged.'
        : 'Adds a shortcut in the sidebar. The collection itself is unchanged.',
    verb: (input) => (input.args['pinned'] === false ? 'Unpin collection' : 'Pin collection')
  },
  // The deepest name given is what it reveals.
  sidebar_reveal: {
    title: (input) =>
      text(input, 'collectionName') !== undefined
        ? `Go to ${subject(text(input, 'collectionName'), 'collection')}${onWhere(input)}`
        : input.dbName !== undefined
          ? `Go to ${subject(input.dbName, 'database')}`
          : `Go to ${subject(input.connectionName, 'connection')}`,
    consequence: 'Selects it in the sidebar and reveals it. Nothing is read or changed.',
    verb: 'Go there'
  },
  // One tool for both: `expanded` says which way.
  sidebar_set_expanded: {
    title: (input) =>
      input.args['expanded'] === false
        ? 'Collapse a branch of the sidebar'
        : 'Expand a branch of the sidebar',
    consequence: `Changes what the sidebar shows. ${WORKSPACE_ONLY}`,
    verb: (input) => (input.args['expanded'] === false ? 'Collapse' : 'Expand')
  },
  sidebar_set_visible: {
    title: 'Show or hide the sidebar',
    consequence: `Changes what is on screen. ${WORKSPACE_ONLY}`,
    verb: 'Toggle sidebar'
  },
  sidebar_folder_set_collapsed: {
    title: 'Open or close a sidebar folder',
    consequence: `Changes what the sidebar shows. ${WORKSPACE_ONLY}`,
    verb: 'Toggle folder'
  },
  sidebar_folder_create: {
    title: (input) => `Create ${subject(text(input, 'name'), 'sidebar folder')}`,
    consequence: 'Adds a folder for organising the sidebar. No database is touched.',
    verb: 'Create folder'
  },
  sidebar_folder_rename: {
    title: (input) => {
      const name = text(input, 'name');
      return name === undefined
        ? 'Rename a sidebar folder'
        : `Rename a sidebar folder to '${name}'`;
    },
    consequence: 'Changes the folder’s label. What is inside it is unchanged.',
    verb: 'Rename folder'
  },
  sidebar_node_move: {
    title: 'Move an item within the sidebar',
    consequence: 'Reorganises the sidebar tree. No database is touched.',
    verb: 'Move item'
  },
  sidebar_node_reorder: {
    title: 'Reorder items in the sidebar',
    consequence: 'Reorganises the sidebar tree. No database is touched.',
    verb: 'Reorder items'
  },

  theme_activate: {
    title: 'Switch the active theme',
    consequence: 'Changes Monghoul’s colours. Nothing else.',
    verb: 'Switch theme'
  },
  theme_create: {
    title: (input) => `Create ${subject(text(input, 'name'), 'theme')}`,
    consequence: 'Adds a theme to your list. Your current one stays in use.',
    verb: 'Create theme'
  },
  theme_update: {
    title: (input) => `Change ${subject(text(input, 'name'), 'theme', 'a saved theme')}`,
    consequence: 'Overwrites that theme’s colours. The previous ones are not kept.',
    verb: 'Update theme'
  },
  activity_capture_set: {
    title: 'Change how much query output is stored',
    consequence:
      'Applies to operation logs written from now on. Entries already recorded are unchanged.',
    verb: 'Change setting'
  },
  toast_show: {
    title: 'Show a notification',
    consequence: 'Puts a message on screen. Nothing else happens.',
    verb: 'Show it'
  },

  // `write`: they change which tools the session exposes.
  enable_tools: {
    title: 'Give the assistant more tools',
    consequence:
      'Widens what this assistant can call, for this session only. Categories you blocked in AI Access stay blocked.',
    verb: 'Allow tools'
  },
  disable_tools: {
    title: 'Take tools away from the assistant',
    consequence:
      'Narrows what this assistant can call for the rest of its session. It can turn them back on itself.',
    verb: 'Remove tools'
  }
};

/** The three strings, or `null`, and the card falls back to the generic sentence. */
export function presentTool(
  toolName: string,
  input: ToolPresenterInput
): MCPApprovalPresentation | null {
  const presenter = isToolName(toolName) ? TOOL_PRESENTERS[toolName] : undefined;
  if (!presenter) return null;

  return {
    title: resolve(presenter.title, input),
    consequence: resolve(presenter.consequence, input),
    verb: resolve(presenter.verb, input)
  };
}

function resolve(copy: Copy, input: ToolPresenterInput): string {
  return typeof copy === 'string' ? copy : copy(input);
}

/** The registered names, for the drift test. */
export function presentedToolNames(): string[] {
  return Object.keys(TOOL_PRESENTERS);
}

/** The class and command name of a Redis command under review, never an argument. */
export function redisReviewStatement(
  command: string,
  write: boolean
): { statementClass: SqlResultClass; command: string } {
  return {
    statementClass: write ? 'dml' : 'read',
    command: command === 'MULTI' ? 'MULTI block' : command
  };
}

/** The command name only; the exact text is in the console and `operation_get`. */
export function redisReviewSummary(input: {
  command: string;
  write: boolean;
  destructive: boolean;
  connectionName: string;
  database: string;
}): string {
  const { command, connectionName, database } = input;
  const kind = input.write ? `${input.destructive ? 'destructive ' : ''}write` : 'read';
  return `An AI assistant wants to run a ${kind} (${command}) on ${connectionName} / db${database}.`;
}
