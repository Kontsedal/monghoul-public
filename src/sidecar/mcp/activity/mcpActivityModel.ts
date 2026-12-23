import type { MCPActivityEntry, MCPApprovalDecision } from '@shared/mcp/mcpActivity';
import type { MCPRiskClass } from '@shared/mcp/mcpApprovals';
import { broadcastEvent } from '../../platform/eventBus';
import { logger } from '../../platform/logger';
import type { MCPActivityRow } from '../../platform/storage/schema';
import type { MCPSettingsManager } from '../access/mcpSettings';
import { toolSummary } from '../toolInfo/toolSummaries';
import { getSessionClient } from '../transport/mcpSessionRegistry';
import type { MCPActivityFilter, MCPActivityRepository } from './mcpActivityRepository';
import { summarizeMCPArgs } from './mcpArgsSummary';

/** The reserved subject key; anything but a non-empty string is absent. */
function subjectOf(argsSummary: unknown): { subject?: string } {
  if (!argsSummary || typeof argsSummary !== 'object') return {};
  const value = (argsSummary as Record<string, unknown>)['_subject'];
  return typeof value === 'string' && value.trim() !== '' ? { subject: value } : {};
}

export interface RecordMCPActivityInput {
  type: MCPActivityRow['type'];
  toolName?: string;
  sessionId?: string;
  /** From the session registry when absent; only the handshake row passes it. */
  client?: { clientName?: string; clientVersion?: string };
  riskClass?: MCPRiskClass;
  target?: { connectionId?: string; dbName?: string; connectionName?: string };
  /** RAW arguments — summarised and redacted here, never stored as handed in. */
  args?: unknown;
  /** The engine of the args' code when they name none (`trailEngine.ts`); never stored. */
  engine?: string;
  /**
   * The subject's name, resolved by the caller before the tool may destroy it (`toolSubjects.ts`).
   */
  subject?: string;
  outcome: MCPActivityRow['outcome'];
  error?: string;
  approval?: { decision: MCPApprovalDecision; decidedAt: number; latencyMs?: number };
  durationMs?: number;
  operationLogId?: string;
  tabId?: string;
  /** The request's operation and the fingerprint of what was submitted. */
  operationId?: string;
  submittedDigest?: string;
}

/** What `resolve` may change about a row already recorded as `pending`. */
export interface ResolveMCPActivityInput {
  outcome?: MCPActivityRow['outcome'];
  error?: string;
  approval?: { decision: MCPApprovalDecision; decidedAt: number; latencyMs?: number };
  durationMs?: number;
  operationLogId?: string;
  tabId?: string;
  /** Written at the claim: the digest of the approved source, and whether the user edited it. */
  executedDigest?: string;
  modifiedByUser?: boolean;
}

/**
 * The one write path into the MCP audit trail. Recording never fails the call it records: every
 * write is caught and logged, and the caller gets `null`.
 */
export class MCPActivityModel {
  private repository: MCPActivityRepository;
  private settings: MCPSettingsManager;

  constructor(repository: MCPActivityRepository, settings: MCPSettingsManager) {
    this.repository = repository;
    this.settings = settings;
  }

  async record(input: RecordMCPActivityInput): Promise<MCPActivityEntry | null> {
    try {
      // Per write, so a settings change applies to the next call.
      const mode = this.settings.get().activityArgsMode;
      const args =
        input.args === undefined
          ? undefined
          : summarizeMCPArgs(input.toolName ?? '', input.args, mode, input.engine);

      // Inside the redacted summary under `_subject`, which no tool argument uses; a name the user
      // can already see.
      const argsSummary =
        input.subject === undefined
          ? args?.summary
          : { ...(args?.summary ?? {}), _subject: input.subject };

      // At write time, since a session id names nothing later.
      const client = input.client ?? getSessionClient(input.sessionId);

      const row = await this.repository.create({
        type: input.type,
        toolName: input.toolName,
        sessionId: input.sessionId,
        clientName: client?.clientName,
        clientVersion: client?.clientVersion,
        riskClass: input.riskClass,
        connectionId: input.target?.connectionId,
        connectionName: input.target?.connectionName,
        dbName: input.target?.dbName,
        argsSummary,
        argsFull: args?.full,
        outcome: input.outcome,
        error: input.error,
        approvalDecision: input.approval?.decision,
        approvalDecidedAt: input.approval?.decidedAt,
        approvalLatencyMs: input.approval?.latencyMs,
        durationMs: input.durationMs,
        operationLogId: input.operationLogId,
        tabId: input.tabId,
        createdAt: Date.now(),
        operationId: input.operationId,
        submittedDigest: input.submittedDigest
      });

      return this.broadcast(row);
    } catch (err) {
      logger.warn({ err, tool: input.toolName }, 'Failed to record MCP activity');
      return null;
    }
  }

  /** Settle a `pending` row and push it again; the renderer upserts by `id`. */
  async resolve(id: string, patch: ResolveMCPActivityInput): Promise<MCPActivityEntry | null> {
    try {
      await this.repository.update(id, {
        outcome: patch.outcome,
        error: patch.error,
        approvalDecision: patch.approval?.decision,
        approvalDecidedAt: patch.approval?.decidedAt,
        approvalLatencyMs: patch.approval?.latencyMs,
        durationMs: patch.durationMs,
        operationLogId: patch.operationLogId,
        tabId: patch.tabId,
        executedDigest: patch.executedDigest,
        modifiedByUser: patch.modifiedByUser
      });

      const row = await this.repository.getById(id);
      return row ? this.broadcast(row) : null;
    } catch (err) {
      logger.warn({ err, id }, 'Failed to resolve MCP activity');
      return null;
    }
  }

  async getById(id: string): Promise<MCPActivityEntry | undefined> {
    const row = await this.repository.getById(id);
    return row ? toActivityEntry(row) : undefined;
  }

  async list(filter?: MCPActivityFilter): Promise<MCPActivityEntry[]> {
    const rows = await this.repository.list(filter);
    return rows.map(toActivityEntry);
  }

  async count(filter?: MCPActivityFilter): Promise<number> {
    return this.repository.count(filter);
  }

  async distinctTools(filter?: MCPActivityFilter): Promise<string[]> {
    return this.repository.distinctTools(filter);
  }

  async distinctClients(filter?: MCPActivityFilter): Promise<string[]> {
    return this.repository.distinctClients(filter);
  }

  async clear(): Promise<void> {
    await this.repository.clear();
  }

  async getStorageSize(): Promise<number> {
    return this.repository.getStorageSize();
  }

  private broadcast(row: MCPActivityRow): MCPActivityEntry {
    const activity = toActivityEntry(row);
    broadcastEvent({ type: 'mcp:activity', payload: { activity } });
    return activity;
  }
}

/** Row → wire shape. Dates become epoch ms; NULL columns become absent fields. */
function toActivityEntry(row: MCPActivityRow): MCPActivityEntry {
  return {
    id: row.id,
    type: row.type,
    toolName: row.toolName ?? undefined,
    sessionId: row.sessionId ?? undefined,
    clientName: row.clientName ?? undefined,
    clientVersion: row.clientVersion ?? undefined,
    riskClass: row.riskClass ?? undefined,
    connectionId: row.connectionId ?? undefined,
    connectionName: row.connectionName ?? undefined,
    dbName: row.dbName ?? undefined,
    argsSummary: (row.argsSummary as Record<string, unknown> | null) ?? undefined,
    // Built at read time, so better presenter copy applies to old rows, and only from the
    // redacted summary.
    title:
      row.toolName === null
        ? undefined
        : (toolSummary(row.toolName, {
            args: (row.argsSummary as Record<string, unknown> | null) ?? {},
            ...(row.connectionName === null ? {} : { connectionName: row.connectionName }),
            ...(row.dbName === null ? {} : { dbName: row.dbName }),
            // Absent on older rows, which get the indefinite copy.
            ...subjectOf(row.argsSummary)
          }) ?? undefined),
    // Absent from `list` rows and from `summary`-mode rows.
    argsFull: row.argsFull ?? undefined,
    outcome: row.outcome,
    error: row.error ?? undefined,
    approvalDecision: row.approvalDecision ?? undefined,
    approvalDecidedAt: row.approvalDecidedAt ?? undefined,
    approvalLatencyMs: row.approvalLatencyMs ?? undefined,
    durationMs: row.durationMs ?? undefined,
    operationLogId: row.operationLogId ?? undefined,
    tabId: row.tabId ?? undefined,
    operationId: row.operationId ?? undefined,
    submittedDigest: row.submittedDigest ?? undefined,
    executedDigest: row.executedDigest ?? undefined,
    modifiedByUser: row.modifiedByUser ?? undefined,
    // Already epoch ms on the column - no conversion, and no whole-second rounding on the way.
    createdAt: row.createdAt
  };
}
