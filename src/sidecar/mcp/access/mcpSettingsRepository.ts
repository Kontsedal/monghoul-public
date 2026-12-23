import {
  defaultMCPToolPolicy,
  type MCPToolPolicy,
  toolPolicyFromReviewMode
} from '@shared/mcp/mcpApprovals';
import {
  normalizeBlockedCategories,
  normalizeBlockedTools,
  type ToolCategory
} from '@shared/mcp/mcpCategories';
import {
  defaultMCPScope,
  denyAllMCPScope,
  type MCPScope,
  normalizeMCPScope
} from '@shared/mcp/mcpScope';
import { normalizeToolSwitches } from '@shared/mcp/mcpToolNames';
import { eq } from 'drizzle-orm';
import { secretAAD } from '../../platform/secrets/fieldEncryption';
import type { SecretsContext, SecretsProvider } from '../../platform/secrets/secrets';
import type { DrizzleDB } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';
import type { MCPArgsMode } from '../activity/mcpArgsSummary';
import { parseStoredMCPScope } from './mcpScopeSchema';
import {
  everyBlockableCategory,
  everyToolName,
  type MCPUnreadableSetting,
  parseStoredBlockedCategories,
  parseStoredBlockedTools,
  parseStoredToolPolicy,
  type StoredRead,
  strictestToolPolicy
} from './mcpSettingsSchema';

/** How much of a tool call's arguments the audit trail keeps. See `mcp/activity/mcpArgsSummary.ts`. */
type MCPActivityArgsMode = MCPArgsMode;

/** The AAD for the MCP bearer token, which grants every tool the scope allows. One row, id 1. */
export const MCP_TOKEN_AAD = secretAAD('mcp_settings', 'token', 'token', 1);

export type MCPSettingsData = {
  enabled: boolean;
  token: string;
  /**
   * A stored token this launch cannot read. Unlike no token, it must not be replaced: a missing
   * keychain for one launch would break every configured client. MCP is refused instead.
   */
  tokenUnreadable?: boolean;
  reviewModeEnabled: boolean;
  port: number | null;
  scope: MCPScope;
  toolPolicy: MCPToolPolicy;
  activityArgsMode: MCPActivityArgsMode;
  /** Tool categories the user has forbidden. `enable_tools` refuses them and every call re-checks. */
  blockedCategories: ToolCategory[];
  /** Individual tools the user has forbidden, inside groups that are otherwise available. */
  blockedTools: string[];
  /**
   * v2 tools that the rewrite of the v1 tool switches left off, because their v1 sources
   * disagreed. Each is also in `blockedTools`; the AI Access settings ask the user to decide.
   */
  toolsToReview: string[];
  /** Runs a query that needs no approval without a tab. It never skips a gate. */
  skipQueryTabs: boolean;
  /**
   * The stored columns that are damaged. Each reads as its strictest value, and a save leaves the
   * column as it is until the caller sends that field again. AI Access says so.
   */
  unreadable?: MCPUnreadableSetting[];
};

/** One stored column's value: as written, the fallback when never set, the strictest when damaged. */
function readColumn<T>(
  read: StoredRead<T>,
  field: MCPUnreadableSetting,
  whenAbsent: () => T,
  strictest: () => T,
  unreadable: MCPUnreadableSetting[]
): T {
  if (read.kind === 'value') return read.value;
  if (read.kind === 'absent') return whenAbsent();
  unreadable.push(field);
  return strictest();
}

/**
 * A fresh install's settings. Review mode starts on. A `scope` this app could not have written
 * fails closed to `denyAllMCPScope`; a NULL scope means corrupt.
 */
const DEFAULT_SETTINGS: MCPSettingsData = {
  enabled: false,
  token: '',
  reviewModeEnabled: true,
  port: null,
  scope: defaultMCPScope(),
  toolPolicy: defaultMCPToolPolicy(),
  activityArgsMode: 'summary',
  // Nothing blocked out of the box. The lazy-exposure default already keeps the surface small,
  // and a fresh install that forbade categories nobody had heard of would be a setting shaped
  // like a warning.
  blockedCategories: [],
  blockedTools: [],
  toolsToReview: [],
  // A tab per query is what every install has had, and the panel is where a user watches what an
  // assistant is doing. Opting out of that is a choice someone makes; it is not one to make for
  // them on first launch.
  skipQueryTabs: false
};

/**
 * The token, and whether an empty answer means none yet or unreadable (`init` mints only for the
 * first).
 */
function readToken(
  stored: string,
  secrets: SecretsContext
): { token: string; tokenUnreadable?: boolean } {
  if (stored === '') return { token: '' };
  const plain = secrets.tryDecrypt(stored, MCP_TOKEN_AAD);
  if (plain === null) return { token: '', tokenUnreadable: true };
  return { token: plain };
}

export class MCPSettingsRepository {
  private db: DrizzleDB;
  private getSecrets: SecretsProvider;
  constructor(db: DrizzleDB, getSecrets: SecretsProvider) {
    this.db = db;
    this.getSecrets = getSecrets;
  }

  async get(): Promise<MCPSettingsData> {
    const secrets = await this.getSecrets();
    const row = await this.db.query.mcpSettings.findFirst({
      where: eq(schema.mcpSettings.id, 1)
    });

    if (!row) {
      return { ...DEFAULT_SETTINGS, scope: defaultMCPScope(), toolPolicy: defaultMCPToolPolicy() };
    }

    const reviewModeEnabled = row.reviewModeEnabled ?? DEFAULT_SETTINGS.reviewModeEnabled;
    const unreadable: MCPUnreadableSetting[] = [];
    const blockedCategories = readColumn(
      parseStoredBlockedCategories(row.blockedCategories),
      'blockedCategories',
      () => [],
      everyBlockableCategory,
      unreadable
    );
    const blockedTools = readColumn(
      parseStoredBlockedTools(row.blockedTools),
      'blockedTools',
      () => [],
      everyToolName,
      unreadable
    );
    // NULL is not "the fresh-install policy": it is an install that predates the column and
    // already said what it wanted through review mode. Deriving keeps that answer.
    const toolPolicy = readColumn(
      parseStoredToolPolicy(row.toolPolicy),
      'toolPolicy',
      () => toolPolicyFromReviewMode(reviewModeEnabled),
      strictestToolPolicy,
      unreadable
    );

    return {
      // Read through the same constant rather than a second copy of each literal: a duplicated
      // `?? false` is where a changed default would fail to follow. The same rule covers the two
      // 1.9.2 columns below — both were added with no DDL default, so what a NULL MEANS is
      // decided here and nowhere else.
      enabled: row.enabled ?? DEFAULT_SETTINGS.enabled,
      ...readToken(row.token, secrets),
      reviewModeEnabled,
      port: row.port || null,
      // A scope this app could not have written denies, ABSENT included. See the header.
      scope: parseStoredMCPScope(row.scope) ?? denyAllMCPScope(),
      toolPolicy,
      activityArgsMode: row.activityArgsMode ?? DEFAULT_SETTINGS.activityArgsMode,
      blockedCategories,
      ...normalizeToolSwitches(blockedTools, row.toolsToReview),
      skipQueryTabs: row.skipQueryTabs ?? DEFAULT_SETTINGS.skipQueryTabs,
      ...(unreadable.length > 0 ? { unreadable } : {})
    };
  }

  async save(settings: Partial<MCPSettingsData>): Promise<MCPSettingsData> {
    const secrets = await this.getSecrets();
    const current = await this.get();
    const merged = { ...current, ...settings };
    if (settings.scope) merged.scope = normalizeMCPScope(settings.scope);
    if (settings.blockedCategories) {
      merged.blockedCategories = normalizeBlockedCategories(settings.blockedCategories);
    }
    if (settings.blockedTools || settings.toolsToReview) {
      Object.assign(
        merged,
        normalizeToolSwitches(
          normalizeBlockedTools(merged.blockedTools),
          settings.toolsToReview ?? current.toolsToReview
        )
      );
    }

    /** `reviewModeEnabled` follows the policy; no control writes the column directly. */
    if (settings.toolPolicy) {
      // `database` is what review mode ever meant: it gated `query_execute` and nothing else.
      merged.reviewModeEnabled = settings.toolPolicy.database === 'ask';
      // The permissions UI sends the three tier decisions and nothing else, because it has no
      // control for the per-tool map. Taking that literally would delete every override the
      // moment somebody moved the Writes dropdown. A caller that means to clear them says so
      // with an empty object, which is a key that IS present.
      if (!('toolOverrides' in settings.toolPolicy) && current.toolPolicy.toolOverrides) {
        merged.toolPolicy = {
          ...settings.toolPolicy,
          toolOverrides: current.toolPolicy.toolOverrides
        };
      }
    }

    // A damaged column stays as it is until the user sends that field again. Writing its strictest
    // reading back would hide the damage, and the user would not know why every tool is off.
    const stillUnreadable = (current.unreadable ?? []).filter(
      (field) => settings[field] === undefined
    );
    delete merged.unreadable;
    if (stillUnreadable.length > 0) merged.unreadable = stillUnreadable;
    const keep = new Set<MCPUnreadableSetting>(stillUnreadable);

    const existing = await this.db.query.mcpSettings.findFirst({
      where: eq(schema.mcpSettings.id, 1)
    });

    /** Return only a token that was stored; a degraded state must not hand back an unsaved one. */
    const wroteToken = settings.token !== undefined && secrets.canWriteSecrets;

    if (!existing) {
      await this.db
        .insert(schema.mcpSettings)
        .values({
          id: 1,
          enabled: merged.enabled,
          token: wroteToken ? secrets.encrypt(merged.token, MCP_TOKEN_AAD) : '',
          reviewModeEnabled: merged.reviewModeEnabled,
          port: merged.port ?? 0,
          scope: merged.scope,
          toolPolicy: merged.toolPolicy,
          activityArgsMode: merged.activityArgsMode,
          blockedCategories: merged.blockedCategories,
          blockedTools: merged.blockedTools,
          toolsToReview: merged.toolsToReview,
          skipQueryTabs: merged.skipQueryTabs,
          updatedAt: new Date()
        })
        .run();
    } else {
      await this.db
        .update(schema.mcpSettings)
        .set({
          enabled: merged.enabled,
          /**
           * Written only when asked: in a degraded key state the decrypted token is `''`, and
           * rewriting it on any setting change would lock every client out.
           */
          token: wroteToken ? secrets.encrypt(merged.token, MCP_TOKEN_AAD) : existing.token,
          reviewModeEnabled: merged.reviewModeEnabled,
          port: merged.port ?? 0,
          scope: merged.scope,
          activityArgsMode: merged.activityArgsMode,
          // Drizzle leaves a column with an `undefined` value out of the UPDATE.
          toolPolicy: keep.has('toolPolicy') ? undefined : merged.toolPolicy,
          blockedCategories: keep.has('blockedCategories') ? undefined : merged.blockedCategories,
          blockedTools: keep.has('blockedTools') ? undefined : merged.blockedTools,
          toolsToReview: merged.toolsToReview,
          skipQueryTabs: merged.skipQueryTabs,
          updatedAt: new Date()
        })
        .where(eq(schema.mcpSettings.id, 1))
        .run();
    }

    // The caller hears the token on disk, and `tokenUnreadable` must agree with it.
    if (wroteToken) {
      const { tokenUnreadable: _replaced, ...rest } = merged;
      return rest;
    }
    return settings.token === undefined ? merged : { ...merged, token: '' };
  }
}
