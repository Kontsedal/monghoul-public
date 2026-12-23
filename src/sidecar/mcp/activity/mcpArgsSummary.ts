/**
 * Turns a tool call's raw arguments into what the audit trail may keep. A row with only the tool
 * name answers nothing; a row with the raw arguments is a credential store (`profile_create`
 * carries a URI with a password). So targets are kept verbatim, query code verbatim under a cap,
 * everything else as a shape, and a credential denylist applies in every mode, `full` included.
 *
 * | mode | targets | query code | everything else |
 * |---|---|---|---|
 * | `metadata` | verbatim | SHAPE (`string(412)`) | shape |
 * | `summary` (default) | verbatim | verbatim, capped | shape |
 * | `full` | verbatim | verbatim, capped | verbatim, denylisted |
 *
 *
 * `metadata` exists because a credential pasted into query text is on no key. Pure module.
 */

import { ARGS_CODE_MAX_BYTES } from '@shared/mcp/mcpApprovals';
import { isCommandProviderId } from '@shared/providers/command/commandRequest';
import {
  redactClickhouseText,
  redactCredentialStrings
} from '../../providers/clickhouse/statements/clickhouseRedaction';
import { redactCommandText } from '../../providers/command/commandRedaction';
import { redactSqlText } from '../../providers/postgresql/contract/postgresqlRedaction';
import { OPERATION_ID_ARGS, TARGET_ARGS } from '../access/mcpTargetArgs';
import type { ToolName } from '../toolInfo/toolNames';
import { UNKNOWN_TRAIL_ENGINE } from './trailEngine';

/** Declared in `@shared/mcp/mcpApprovals`, since the renderer reads truncated previews. */
export { ARGS_CODE_MAX_BYTES };

/** Caps on the verbatim half, since the default mode writes it for every call. */
export const VERBATIM_STRING_MAX = 200;
export const VERBATIM_ARRAY_MAX = 20;

/** Anything matching this is `[redacted]` in EVERY mode, at any depth. */
const SECRET_KEY = /uri|password|token|secret|privateKey|passphrase|apiKey|authorization/i;

const REDACTED = '[redacted]';

/**
 * What a call acted on; the connection, database and operation keys come from the scope guard's
 * module.
 */
const TARGET_KEYS = new Set<string>([
  ...TARGET_ARGS.flatMap(({ connection, database }) => [connection, database]),
  ...OPERATION_ID_ARGS,
  // Collections, in both the single-target and the clone-pair spellings (`cloneDataTools.ts`).
  'collectionName',
  'sourceCollectionName',
  'targetCollectionName',
  // The bare `id` the sidebar and favourite tools name their subject with — including two of the
  // nine destructive tools, whose audit row identifies nothing at all without it
  // (`sidebar_node_remove`, `favorite_remove`).
  'id',
  'themeId',
  'tabId',
  'tabIds',
  // The Database Map tools select a relationship by id, and `mongodb_map_set_verdict` says what
  // it does to it and, for an `add`, between which collections.
  'relationshipId',
  'action',
  'fromCollection',
  'toCollection',
  'panelId',
  'targetPanelId',
  'windowId',
  'title',
  'name',
  // The meta tools' subject.
  'category',
  'categories',
  'tools',
  // The engine a code argument is for: the card reads it to know a Redis hint is a sentence, not
  // a name in the code.
  'providerId'
]);

/** Where a `code` argument is the payload rather than an incidental string. */
const CODE_TOOLS: ReadonlySet<string> = new Set<ToolName>([
  'query_execute',
  // The statement whose plan it reads.
  'query_explain',
  'workspace_open',
  'workspace_update',
  // A saved query carries its code too, so the trail caps and keeps it as code.
  'favorite_save'
]);

/** How much of a call's arguments the trail keeps. See the table in this module's header. */
export type MCPArgsMode = 'metadata' | 'summary' | 'full';

export interface MCPArgsSummaryResult {
  summary: Record<string, unknown>;
  /** Only populated under mode `'full'`. */
  full?: Record<string, unknown>;
}

export function summarizeMCPArgs(
  toolName: string,
  args: unknown,
  mode: MCPArgsMode,
  engine?: string
): MCPArgsSummaryResult {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { summary: {} };
  const record = args as Record<string, unknown>;
  // The code's engine: the call's own `providerId`, else the one the trail looked up for it
  // (`trailEngine.ts`), which never shows as an argument.
  const codeEngine = record['providerId'] ?? engine;

  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (SECRET_KEY.test(key)) {
      summary[key] = REDACTED;
      continue;
    }
    // `metadata` falls through to the shape branch below, which turns the code into
    // `string(412)` — the row still records that a query was submitted and how big it was.
    if (mode !== 'metadata' && isCodeArg(toolName, key, value)) {
      summary[key] = capCode(redactCode(value as string, codeEngine));
      continue;
    }
    summary[key] = TARGET_KEYS.has(key) ? capVerbatim(value) : shapeOf(value);
  }

  if (mode !== 'full') return { summary };
  const full = redactDeep(record) as Record<string, unknown>;
  if (isCodeArg(toolName, 'code', full['code'])) {
    full['code'] = redactCode(full['code'] as string, codeEngine);
  }
  withoutParameterTexts(full);
  // A request's text is code too: `query_execute` sends `request.text`.
  const request = full['request'];
  if (
    CODE_TOOLS.has(toolName) &&
    request &&
    typeof request === 'object' &&
    !Array.isArray(request) &&
    typeof (request as Record<string, unknown>)['text'] === 'string'
  ) {
    const fields = request as Record<string, unknown>;
    fields['text'] = redactCode(fields['text'] as string, fields['providerId']);
  }
  return { summary, full };
}

/**
 * A SQL request's query parameters with each value blanked: the trail keeps the names, as the log
 * keeps them. The values can be the user's, from a draft an assistant reads.
 */
function withoutParameterTexts(full: Record<string, unknown>): void {
  const request = full['request'];
  if (!request || typeof request !== 'object' || Array.isArray(request)) return;
  const parameters = (request as Record<string, unknown>)['parameters'];
  if (!Array.isArray(parameters)) return;
  (request as Record<string, unknown>)['parameters'] = parameters.map((parameter) =>
    parameter && typeof parameter === 'object' && !Array.isArray(parameter)
      ? { ...(parameter as Record<string, unknown>), text: REDACTED }
      : parameter
  );
}

/** Code redacted by its engine's rules; an unknown engine keeps only the shape. */
function redactCode(code: string, providerId: unknown): string {
  if (providerId === UNKNOWN_TRAIL_ENGINE) return shapeOf(code);
  if (typeof providerId === 'string' && isCommandProviderId(providerId)) {
    return redactCommandText(providerId, code);
  }
  if (providerId === 'clickhouse') return redactClickhouseText(code);
  if (providerId === 'postgresql') return redactSqlText(code);
  return redactSqlText(redactCredentialStrings(code));
}

function isCodeArg(toolName: string, key: string, value: unknown): boolean {
  return key === 'code' && typeof value === 'string' && CODE_TOOLS.has(toolName);
}

function capCode(code: string): string {
  if (code.length <= ARGS_CODE_MAX_BYTES) return code;
  return `${code.slice(0, ARGS_CODE_MAX_BYTES)}\n/* ... truncated, ${code.length} characters total */`;
}

/** A bounded target; an object here is not a target, so it is shaped. */
function capVerbatim(value: unknown): unknown {
  if (typeof value === 'string') return capString(value);
  if (Array.isArray(value)) {
    const kept = value.slice(0, VERBATIM_ARRAY_MAX).map(capVerbatim);
    if (value.length <= VERBATIM_ARRAY_MAX) return kept;
    return { _truncated: true, _totalItems: value.length, _items: kept };
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  return shapeOf(value);
}

function capString(value: string): string {
  if (value.length <= VERBATIM_STRING_MAX) return value;
  return `${value.slice(0, VERBATIM_STRING_MAX)}...[truncated, ${value.length} chars]`;
}

/** What a value IS, with nothing of what it contains. */
function shapeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `array(${value.length})`;
  switch (typeof value) {
    case 'string':
      return `string(${value.length})`;
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object': {
      const keys = Object.keys(value as object).length;
      return `object(${keys} ${keys === 1 ? 'key' : 'keys'})`;
    }
    default:
      return typeof value;
  }
}

/** The denylist at every depth, so a nested auth config cannot leak. */
function redactDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactDeep);
  if (!value || typeof value !== 'object') return value;

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? REDACTED : redactDeep(child);
  }
  return out;
}
