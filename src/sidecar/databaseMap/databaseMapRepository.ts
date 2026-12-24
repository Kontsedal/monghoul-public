import type {
  DatabaseMapRelationship,
  RelationshipEnd,
  RelationshipEvidence,
  RelationshipOrigin,
  RelationshipTier,
  RelationshipVerdict,
  ScanOptions,
  ScanStatus
} from '@shared/databaseMap/databaseMap';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

/**
 * The two Database Map tables. The rule on the read side is the one the tab decoder states:
 * **degrade the field, never the row**. A JSON column that no longer parses reads as empty, so
 * one bad blob cannot hide a user's verdicts.
 */

const evidenceSchema = z
  .object({
    values: z
      .object({
        tested: z.number(),
        matched: z.number(),
        valueType: z.string(),
        checkedAt: z.string()
      })
      .optional()
      .catch(undefined),
    valuesUnknown: z
      .enum(['timeout', 'unauthorized', 'error', 'not-checked'])
      .optional()
      .catch(undefined),
    rivals: z.array(z.string()).catch([]),
    rivalsChecked: z.number().catch(0),
    nameMatch: z.enum(['exact', 'partial', 'self', 'none']).catch('none'),
    sourceTypes: z.record(z.string(), z.number()).catch({}),
    targetType: z.string().optional().catch(undefined),
    targetDocuments: z.number().optional().catch(undefined),
    queryUses: z.number().catch(0),
    querySources: z.array(z.string()).catch([]),
    dbRef: z.boolean().catch(false),
    sourceIndexed: z.boolean().optional().catch(undefined),
    targetUnique: z.boolean().optional().catch(undefined),
    noUniqueKey: z.literal(true).optional().catch(undefined),
    rivalsByName: z.literal(true).optional().catch(undefined),
    presence: z
      .object({ documents: z.number(), sampled: z.number() })
      .catch({ documents: 0, sampled: 0 }),
    arrayShape: z.object({ median: z.number(), max: z.number() }).optional().catch(undefined),
    rule: z.literal('gridfs').optional().catch(undefined)
  })
  .nullable()
  .catch(null);

const TIERS: readonly RelationshipTier[] = ['verified', 'likely', 'possible'];

function toRelationship(row: schema.DatabaseMapRelationshipRow): DatabaseMapRelationship {
  const evidence = evidenceSchema.parse(row.evidence ?? null) as RelationshipEvidence | null;
  return {
    id: row.id,
    source: { collection: row.sourceCollection, path: row.sourcePath },
    target: { collection: row.targetCollection, path: row.targetPath },
    tier: TIERS.includes(row.tier) ? row.tier : 'possible',
    score: row.score,
    evidence,
    verdict: row.verdict ?? null,
    ...(row.verdictOrigin ? { verdictOrigin: row.verdictOrigin } : {}),
    ...(row.verdictAt ? { verdictAt: new Date(row.verdictAt).toISOString() } : {}),
    origin: row.origin,
    ...(row.note ? { note: row.note } : {}),
    ...(row.mcpClient ? { mcpClient: row.mcpClient } : {}),
    updatedAt: new Date(row.updatedAt).toISOString()
  };
}

/** What the scan writes about one relationship. The verdict is not in it, on purpose. */
export type MeasuredRelationship = {
  source: RelationshipEnd;
  target: RelationshipEnd;
  tier: RelationshipTier;
  score: number;
  evidence: RelationshipEvidence | null;
};

export type ScanRow = {
  id: string;
  connectionId: string;
  dbName: string;
  status: ScanStatus;
  options: ScanOptions | null;
  checkpoint: { done: string[] } | null;
  collections: unknown;
  summary: unknown;
  snapshot: unknown;
  startedAt: number;
  finishedAt: number | null;
};

const checkpointSchema = z
  .object({ done: z.array(z.string()) })
  .nullable()
  .catch(null);
const optionsSchema = z
  .object({ sampleSize: z.number(), deadlineSeconds: z.number(), verify: z.boolean() })
  .nullable()
  .catch(null);
const SCAN_STATUSES: readonly ScanStatus[] = ['running', 'stopped', 'finished', 'failed'];

function toScanRow(row: schema.DatabaseMapScanRow): ScanRow {
  return {
    id: row.id,
    connectionId: row.connectionId,
    dbName: row.dbName,
    status: SCAN_STATUSES.includes(row.status) ? row.status : 'failed',
    options: optionsSchema.parse(row.options ?? null),
    checkpoint: checkpointSchema.parse(row.checkpoint ?? null),
    collections: row.collections ?? null,
    summary: row.summary ?? null,
    snapshot: row.snapshot ?? null,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt ?? null
  };
}

export class DatabaseMapRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  async listRelationships(
    connectionId: string,
    dbName: string
  ): Promise<DatabaseMapRelationship[]> {
    const rows = await this.db.query.databaseMapRelationships.findMany({
      where: and(
        eq(schema.databaseMapRelationships.connectionId, connectionId),
        eq(schema.databaseMapRelationships.dbName, dbName)
      )
    });
    return rows.map(toRelationship);
  }

  async getRelationship(
    id: string
  ): Promise<(DatabaseMapRelationship & { connectionId: string; dbName: string }) | null> {
    const row = await this.db.query.databaseMapRelationships.findFirst({
      where: eq(schema.databaseMapRelationships.id, id)
    });
    return row
      ? { ...toRelationship(row), connectionId: row.connectionId, dbName: row.dbName }
      : null;
  }

  /**
   * Write what a scan measured about one relationship. An existing row keeps its id, its
   * origin, its note and its verdict; only the measurement moves.
   */
  async upsertMeasured(
    connectionId: string,
    dbName: string,
    measured: MeasuredRelationship,
    now: number,
    newId: () => string
  ): Promise<void> {
    await this.db
      .insert(schema.databaseMapRelationships)
      .values({
        id: newId(),
        connectionId,
        dbName,
        sourceCollection: measured.source.collection,
        sourcePath: measured.source.path,
        targetCollection: measured.target.collection,
        targetPath: measured.target.path,
        tier: measured.tier,
        score: measured.score,
        evidence: measured.evidence,
        origin: 'scan',
        createdAt: now,
        updatedAt: now
      })
      .onConflictDoUpdate({
        target: [
          schema.databaseMapRelationships.connectionId,
          schema.databaseMapRelationships.dbName,
          schema.databaseMapRelationships.sourceCollection,
          schema.databaseMapRelationships.sourcePath,
          schema.databaseMapRelationships.targetCollection,
          schema.databaseMapRelationships.targetPath
        ],
        set: {
          tier: measured.tier,
          score: measured.score,
          evidence: measured.evidence,
          updatedAt: now
        }
      });
  }

  /** Add a relationship by hand or over MCP. An existing row gets the new origin's verdict. */
  async addRelationship(params: {
    id: string;
    connectionId: string;
    dbName: string;
    source: RelationshipEnd;
    target: RelationshipEnd;
    // A catalog line is read on each open and never stored.
    origin: Exclude<RelationshipOrigin, 'scan' | 'catalog'>;
    measured: Omit<MeasuredRelationship, 'source' | 'target'>;
    verdict: RelationshipVerdict | null;
    note?: string;
    /** The assistant, for an MCP write. */
    mcpClient?: string;
    now: number;
  }): Promise<string> {
    const existing = await this.db.query.databaseMapRelationships.findFirst({
      where: and(
        eq(schema.databaseMapRelationships.connectionId, params.connectionId),
        eq(schema.databaseMapRelationships.dbName, params.dbName),
        eq(schema.databaseMapRelationships.sourceCollection, params.source.collection),
        eq(schema.databaseMapRelationships.sourcePath, params.source.path),
        eq(schema.databaseMapRelationships.targetCollection, params.target.collection),
        eq(schema.databaseMapRelationships.targetPath, params.target.path)
      )
    });
    const verdictFields = {
      verdict: params.verdict,
      verdictOrigin: params.verdict
        ? params.origin === 'mcp'
          ? ('mcp' as const)
          : ('user' as const)
        : null,
      verdictAt: params.verdict ? params.now : null
    };
    if (existing) {
      await this.db
        .update(schema.databaseMapRelationships)
        .set({
          ...verdictFields,
          note: params.note ?? existing.note,
          ...(params.origin === 'mcp' ? { mcpClient: params.mcpClient ?? null } : {}),
          updatedAt: params.now
        })
        .where(eq(schema.databaseMapRelationships.id, existing.id));
      return existing.id;
    }
    await this.db.insert(schema.databaseMapRelationships).values({
      id: params.id,
      connectionId: params.connectionId,
      dbName: params.dbName,
      sourceCollection: params.source.collection,
      sourcePath: params.source.path,
      targetCollection: params.target.collection,
      targetPath: params.target.path,
      tier: params.measured.tier,
      score: params.measured.score,
      evidence: params.measured.evidence,
      origin: params.origin,
      note: params.note ?? null,
      mcpClient: params.origin === 'mcp' ? (params.mcpClient ?? null) : null,
      ...verdictFields,
      createdAt: params.now,
      updatedAt: params.now
    });
    return params.id;
  }

  /** A person's verdict keeps the assistant that added the row; an assistant's names itself. */
  async setVerdict(
    id: string,
    verdict: RelationshipVerdict | null,
    origin: 'user' | 'mcp',
    now: number,
    mcpClient?: string
  ): Promise<boolean> {
    const result = await this.db
      .update(schema.databaseMapRelationships)
      .set({
        verdict,
        verdictOrigin: verdict ? origin : null,
        verdictAt: verdict ? now : null,
        ...(origin === 'mcp' ? { mcpClient: mcpClient ?? null } : {}),
        updatedAt: now
      })
      .where(eq(schema.databaseMapRelationships.id, id))
      .returning({ id: schema.databaseMapRelationships.id });
    return result.length > 0;
  }

  async deleteRelationship(id: string): Promise<void> {
    await this.db
      .delete(schema.databaseMapRelationships)
      .where(eq(schema.databaseMapRelationships.id, id));
  }

  /**
   * Delete the relationships of a database. `keepDecisions` keeps each one that a person or an
   * assistant added or gave a verdict. Returns how many it deleted.
   */
  async deleteRelationships(
    connectionId: string,
    dbName: string,
    keepDecisions: boolean
  ): Promise<number> {
    const table = schema.databaseMapRelationships;
    const deleted = await this.db
      .delete(table)
      .where(
        and(
          eq(table.connectionId, connectionId),
          eq(table.dbName, dbName),
          ...(keepDecisions ? [eq(table.origin, 'scan'), isNull(table.verdict)] : [])
        )
      )
      .returning({ id: table.id });
    return deleted.length;
  }

  async latestScan(connectionId: string, dbName: string): Promise<ScanRow | null> {
    const row = await this.db.query.databaseMapScans.findFirst({
      where: and(
        eq(schema.databaseMapScans.connectionId, connectionId),
        eq(schema.databaseMapScans.dbName, dbName)
      ),
      orderBy: [desc(schema.databaseMapScans.startedAt)]
    });
    return row ? toScanRow(row) : null;
  }

  async listScans(connectionId: string, dbName: string, limit: number): Promise<ScanRow[]> {
    const rows = await this.db.query.databaseMapScans.findMany({
      where: and(
        eq(schema.databaseMapScans.connectionId, connectionId),
        eq(schema.databaseMapScans.dbName, dbName)
      ),
      orderBy: [desc(schema.databaseMapScans.startedAt)],
      limit
    });
    return rows.map(toScanRow);
  }

  async insertScan(
    row: Omit<ScanRow, 'snapshot'> & { snapshot?: unknown },
    now: number
  ): Promise<void> {
    await this.db.insert(schema.databaseMapScans).values({
      id: row.id,
      connectionId: row.connectionId,
      dbName: row.dbName,
      status: row.status,
      options: row.options,
      checkpoint: row.checkpoint,
      collections: row.collections,
      summary: row.summary,
      snapshot: row.snapshot ?? null,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      updatedAt: now
    });
  }

  async updateScan(
    id: string,
    patch: Partial<
      Pick<
        ScanRow,
        'status' | 'options' | 'checkpoint' | 'collections' | 'summary' | 'snapshot' | 'finishedAt'
      >
    >,
    now: number
  ): Promise<void> {
    await this.db
      .update(schema.databaseMapScans)
      .set({ ...patch, updatedAt: now })
      .where(eq(schema.databaseMapScans.id, id));
  }

  async deleteScan(id: string): Promise<void> {
    await this.db.delete(schema.databaseMapScans).where(eq(schema.databaseMapScans.id, id));
  }

  /** Delete every scan of a database, and with them its history. Returns how many it deleted. */
  async deleteScans(connectionId: string, dbName: string): Promise<number> {
    const table = schema.databaseMapScans;
    const deleted = await this.db
      .delete(table)
      .where(and(eq(table.connectionId, connectionId), eq(table.dbName, dbName)))
      .returning({ id: table.id });
    return deleted.length;
  }
}
