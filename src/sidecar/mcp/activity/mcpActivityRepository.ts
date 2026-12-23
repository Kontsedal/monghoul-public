import { currentToolName, toolFamily } from '@shared/mcp/mcpToolNames';
import { and, desc, eq, gte, inArray, like, lte, ne, or, type SQL, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { logger } from '../../platform/logger';
import type { DrizzleDB } from '../../platform/storage/database';
import type { MCPActivityRow, NewMCPActivityRow } from '../../platform/storage/schema';
import * as schema from '../../platform/storage/schema';

/** Fixed, not configurable: the audited party must not be able to shrink its own audit trail. */
export const MCP_ACTIVITY_RETENTION = 1000;

/**
 * The error a row gets when a quit left it `pending`. A fixed sentence:
 * it names no value of the request.
 */
export const STALE_PENDING_TEXT = 'Monghoul closed before this request was settled.';

/** Over the cap, a marker is stored instead of the payload. */
export const ARGS_FULL_MAX_BYTES = 32 * 1024;

/** The same cap for the default summary mode; many small values still add up. */
export const ARGS_SUMMARY_MAX_BYTES = 16 * 1024;

export interface MCPActivityFilter {
  type?: 'session_init' | 'tool_call';
  toolName?: string;
  outcome?: MCPActivityRow['outcome'];
  riskClass?: NonNullable<MCPActivityRow['riskClass']>;
  connectionId?: string;
  sessionId?: string;
  clientName?: string;
  /** The log this call produced; the link is stored on the audit row only. */
  operationLogId?: string;
  searchQuery?: string;
  startDate?: Date;
  endDate?: Date;
  limit?: number;
  offset?: number;
}

/** Persists the MCP audit trail in SQLite. */
export class MCPActivityRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /** `createdAt` is optional in and stamped here, so no caller has to know the unit. */
  async create(
    data: Omit<NewMCPActivityRow, 'id' | 'createdAt'> & { createdAt?: number }
  ): Promise<MCPActivityRow> {
    const id = nanoid();

    const argsFull = capBlob(data.argsFull, ARGS_FULL_MAX_BYTES);
    const argsSummary = capBlob(data.argsSummary, ARGS_SUMMARY_MAX_BYTES);

    // Resolve connectionName if not provided but connectionId exists. A miss is fine and
    // expected: recording a call against a connection that does not exist is one of the things
    // this table is FOR, which is also why the column carries no foreign key.
    let connectionName = data.connectionName;
    if (!connectionName && data.connectionId) {
      const conn = await this.db.query.connections.findFirst({
        where: eq(schema.connections.id, data.connectionId),
        columns: { name: true }
      });
      connectionName = conn?.name;
    }

    await this.db
      .insert(schema.mcpActivity)
      .values({
        id,
        type: data.type,
        toolName: data.toolName,
        sessionId: data.sessionId,
        clientName: data.clientName,
        clientVersion: data.clientVersion,
        riskClass: data.riskClass,
        connectionId: data.connectionId,
        connectionName,
        dbName: data.dbName,
        argsSummary,
        argsFull,
        outcome: data.outcome,
        error: data.error,
        approvalDecision: data.approvalDecision,
        approvalDecidedAt: data.approvalDecidedAt,
        approvalLatencyMs: data.approvalLatencyMs,
        durationMs: data.durationMs,
        operationLogId: data.operationLogId,
        tabId: data.tabId,
        createdAt: data.createdAt ?? Date.now(),
        operationId: data.operationId,
        submittedDigest: data.submittedDigest
      })
      .run();

    // Never after the insert has committed: the row IS the audit record, and losing it because
    // housekeeping failed would be the one outcome this table exists to prevent.
    try {
      await this.cleanupOldEntries();
    } catch (err) {
      logger.warn({ err }, 'MCP activity retention sweep failed');
    }

    const row = await this.getById(id);
    if (!row) {
      throw new Error('Failed to create MCP activity entry');
    }
    return row;
  }

  /**
   * Settle a row recorded as `pending`. Drizzle omits `undefined` from `.set()`, so a patch
   * naming only the fields that changed leaves the rest alone — which is what a resolve is.
   */
  async update(id: string, patch: Partial<Omit<NewMCPActivityRow, 'id'>>): Promise<void> {
    await this.db.update(schema.mcpActivity).set(patch).where(eq(schema.mcpActivity.id, id)).run();
  }

  /** Settle rows a quit left `pending`, keeping their decision. Runs before MCP starts. */
  async expireStalePending(): Promise<number> {
    const pending = eq(schema.mcpActivity.outcome, 'pending');
    const stale = await this.db
      .select({ id: schema.mcpActivity.id })
      .from(schema.mcpActivity)
      .where(pending)
      .all();
    if (stale.length === 0) return 0;
    await this.db
      .update(schema.mcpActivity)
      .set({ outcome: 'expired', error: STALE_PENDING_TEXT })
      .where(pending)
      .run();
    return stale.length;
  }

  /** By ID — the only read that includes `argsFull`. */
  async getById(id: string): Promise<MCPActivityRow | undefined> {
    const row = await this.db.query.mcpActivity.findFirst({
      where: eq(schema.mcpActivity.id, id)
    });
    return row || undefined;
  }

  /** Excludes `argsFull` — the feed renders 50 rows at a time and never shows it. */
  async list(filter?: MCPActivityFilter): Promise<MCPActivityRow[]> {
    const conditions = this.buildConditions(filter);

    const rows = await this.db
      .select({
        id: schema.mcpActivity.id,
        type: schema.mcpActivity.type,
        toolName: schema.mcpActivity.toolName,
        sessionId: schema.mcpActivity.sessionId,
        clientName: schema.mcpActivity.clientName,
        clientVersion: schema.mcpActivity.clientVersion,
        riskClass: schema.mcpActivity.riskClass,
        connectionId: schema.mcpActivity.connectionId,
        connectionName: schema.mcpActivity.connectionName,
        dbName: schema.mcpActivity.dbName,
        argsSummary: schema.mcpActivity.argsSummary,
        outcome: schema.mcpActivity.outcome,
        error: schema.mcpActivity.error,
        approvalDecision: schema.mcpActivity.approvalDecision,
        approvalDecidedAt: schema.mcpActivity.approvalDecidedAt,
        approvalLatencyMs: schema.mcpActivity.approvalLatencyMs,
        durationMs: schema.mcpActivity.durationMs,
        operationLogId: schema.mcpActivity.operationLogId,
        tabId: schema.mcpActivity.tabId,
        // The operation and the edit flag of a reviewed query.
        operationId: schema.mcpActivity.operationId,
        modifiedByUser: schema.mcpActivity.modifiedByUser,
        createdAt: schema.mcpActivity.createdAt
      })
      .from(schema.mcpActivity)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(schema.mcpActivity.createdAt), desc(sql`rowid`))
      .limit(filter?.limit ?? 200)
      .offset(filter?.offset ?? 0)
      .all();

    return rows as MCPActivityRow[];
  }

  async count(filter?: MCPActivityFilter): Promise<number> {
    const conditions = this.buildConditions(filter);

    let query = this.db
      .select({ count: sql<number>`count(*)` })
      .from(schema.mcpActivity)
      .$dynamic();
    if (conditions.length > 0) {
      query = query.where(and(...conditions));
    }

    const result = await query.all();
    return result[0]?.count || 0;
  }

  /** Every tool in the trail, narrowed by the other filters, so page 3's tools can be chosen. */
  async distinctTools(filter?: MCPActivityFilter): Promise<string[]> {
    const conditions = this.buildConditions({ ...filter, toolName: undefined });

    let query = this.db
      .selectDistinct({ toolName: schema.mcpActivity.toolName })
      .from(schema.mcpActivity)
      .$dynamic();
    if (conditions.length > 0) {
      query = query.where(and(...conditions));
    }

    const rows = (await query.all()) as { toolName: string | null }[];
    // A row written with a v1 name is offered as its v2 tool: the
    // filter then matches the whole family, so one entry finds both.
    const names = new Set(
      rows
        .map((row) => row.toolName)
        .filter((name): name is string => Boolean(name))
        .map(currentToolName)
    );
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  /** Every client in the trail, as `distinctTools`. */
  async distinctClients(filter?: MCPActivityFilter): Promise<string[]> {
    const conditions = this.buildConditions({ ...filter, clientName: undefined });

    let query = this.db
      .selectDistinct({ clientName: schema.mcpActivity.clientName })
      .from(schema.mcpActivity)
      .$dynamic();
    if (conditions.length > 0) {
      query = query.where(and(...conditions));
    }

    const rows = (await query.all()) as { clientName: string | null }[];
    return rows
      .map((row) => row.clientName)
      .filter((name): name is string => Boolean(name))
      .sort((a, b) => a.localeCompare(b));
  }

  /** Only the user can do this — no MCP tool erases the AI's own audit trail. */
  async clear(): Promise<void> {
    await this.db.delete(schema.mcpActivity).run();
  }

  async getStorageSize(): Promise<number> {
    const result = await this.db
      .select({
        size: sql<number>`SUM(
          COALESCE(LENGTH(${schema.mcpActivity.id}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.type}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.toolName}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.sessionId}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.clientName}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.clientVersion}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.riskClass}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.connectionId}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.connectionName}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.dbName}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.argsSummary}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.argsFull}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.outcome}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.error}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.approvalDecision}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.operationLogId}), 0) +
          COALESCE(LENGTH(${schema.mcpActivity.tabId}), 0) +
          32
        )`
      })
      .from(schema.mcpActivity)
      .all();

    return result[0]?.size || 0;
  }

  private buildConditions(filter?: MCPActivityFilter): SQL[] {
    const conditions: SQL[] = [];

    if (filter?.type) {
      conditions.push(eq(schema.mcpActivity.type, filter.type));
    }

    if (filter?.toolName) {
      // Exact match on the tool's family, so a v2 tool also matches its v1 names.
      conditions.push(inArray(schema.mcpActivity.toolName, toolFamily(filter.toolName)));
    }

    if (filter?.outcome) {
      conditions.push(eq(schema.mcpActivity.outcome, filter.outcome));
    }

    if (filter?.riskClass) {
      conditions.push(eq(schema.mcpActivity.riskClass, filter.riskClass));
    }

    if (filter?.connectionId) {
      conditions.push(eq(schema.mcpActivity.connectionId, filter.connectionId));
    }

    if (filter?.sessionId) {
      conditions.push(eq(schema.mcpActivity.sessionId, filter.sessionId));
    }

    // Exact, like the tool filter and for the same reason: the value comes from `distinctClients`
    // rather than a keyboard, and a LIKE would let `Claude` swallow `Claude Code`.
    if (filter?.clientName) {
      conditions.push(eq(schema.mcpActivity.clientName, filter.clientName));
    }

    if (filter?.operationLogId) {
      conditions.push(eq(schema.mcpActivity.operationLogId, filter.operationLogId));
    }

    if (filter?.searchQuery) {
      const pattern = `%${filter.searchQuery}%`;
      conditions.push(
        or(
          like(schema.mcpActivity.toolName, pattern),
          like(schema.mcpActivity.clientName, pattern),
          like(schema.mcpActivity.connectionName, pattern),
          like(schema.mcpActivity.dbName, pattern),
          like(schema.mcpActivity.error, pattern),
          // The summary is stored as JSON text, so a LIKE over it reaches the target
          // identifiers kept verbatim inside it — the collection name, the tab id, the code.
          like(schema.mcpActivity.argsSummary, pattern)
        )!
      );
    }

    // Dates in, epoch ms on the column - the filter speaks the same language as its sibling in
    // `operationLogsRepository`, and only the comparison knows the storage differs.
    if (filter?.startDate) {
      conditions.push(gte(schema.mcpActivity.createdAt, filter.startDate.getTime()));
    }

    if (filter?.endDate) {
      conditions.push(lte(schema.mcpActivity.createdAt, filter.endDate.getTime()));
    }

    return conditions;
  }

  private async cleanupOldEntries(): Promise<void> {
    await this.db
      .delete(schema.mcpActivity)
      .where(
        and(
          /** A `pending` row is never evicted: its decision would be recorded nowhere. */
          ne(schema.mcpActivity.outcome, 'pending'),
          // `rowid DESC` breaks ties within one millisecond. Pending rows count toward the cap
          // but are kept, so the table may briefly exceed it.
          sql`${schema.mcpActivity.id} NOT IN (
            SELECT ${schema.mcpActivity.id} FROM ${schema.mcpActivity}
            ORDER BY ${schema.mcpActivity.createdAt} DESC, rowid DESC
            LIMIT ${MCP_ACTIVITY_RETENTION}
          )`
        )!
      )
      .run();
  }
}

/** Over the cap, the column stores a marker rather than the payload. */
function capBlob(value: unknown, maxBytes: number): unknown {
  if (!value) return value;
  const serialized = JSON.stringify(value);
  if (serialized.length <= maxBytes) return value;
  return { _truncated: true, _originalSize: serialized.length };
}
