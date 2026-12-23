import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type DatabaseMap,
  type DatabaseMapRelationship,
  DEFAULT_SCAN_OPTIONS,
  type RelationshipTier
} from '@shared/databaseMap/databaseMap';
import {
  FINDING_GROUP,
  FINDING_KIND_LABEL,
  FINDING_KINDS,
  findingSubject,
  findingText
} from '@shared/databaseMap/databaseMapFindings';
import { evidenceLines, whyNotVerified } from '@shared/databaseMap/databaseMapText';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { findJoinPath } from '../../databaseMap/joinPath';
import { broadcastEvent } from '../../platform/eventBus';
import { setMCPActivityContext } from '../activity/mcpActivityContext';
import type { MCPToolContext } from '../mcpToolContext';
import { getSessionClient } from '../transport/mcpSessionRegistry';
import { isAnswer, type MapDialect, mapDialects } from './databaseMapDialects';

const TIER_RANK: Record<RelationshipTier, number> = { verified: 0, likely: 1, possible: 2 };

/** The relationships within `hops` of `collection`, both directions. */
function neighbourhood(
  map: DatabaseMap,
  collection: string,
  hops: number
): { names: Set<string>; relationships: DatabaseMapRelationship[] } {
  const names = new Set([collection]);
  let frontier = new Set([collection]);
  for (let hop = 0; hop < hops; hop++) {
    const next = new Set<string>();
    for (const r of map.relationships) {
      if (frontier.has(r.source.collection) && !names.has(r.target.collection))
        next.add(r.target.collection);
      if (frontier.has(r.target.collection) && !names.has(r.source.collection))
        next.add(r.source.collection);
    }
    for (const name of next) names.add(name);
    frontier = next;
  }
  return {
    names,
    relationships: map.relationships.filter(
      (r) => names.has(r.source.collection) && names.has(r.target.collection)
    )
  };
}

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }]
});
const failure = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true as const
});

/** A relationship as the tools report it back. */
function describe(dialect: MapDialect, r: DatabaseMapRelationship) {
  return {
    id: r.id,
    from: dialect.label(r.source),
    to: dialect.label(r.target),
    tier: r.tier,
    verdict: r.verdict,
    origin: r.origin
  };
}

/** The name of each of a dialect's tools, such as `postgresql_map_get`. */
const toolNames = (dialect: MapDialect) => (tool: string) => `${dialect.prefix}_map_${tool}`;

/**
 * The Database Map over MCP: read it, start a scan, open the tab, find a join path, read the
 * findings, and confirm, dismiss or add a relationship.
 *
 * The map is the one place an assistant can learn how collections join without reading
 * documents, which is why `instructions.ts` says to call `mongodb_map_get` before writing a
 * `$lookup`. PostgreSQL has the same six tools as `postgresql_map_*`: the same
 * handlers over the PostgreSQL map provider, with the declared foreign keys, the Likely lines,
 * its Scan of their values, and SQL joins where MongoDB writes `$lookup` stages.
 */
export function registerDatabaseMapTools(server: MCPServer, deps: MCPToolContext) {
  for (const dialect of mapDialects(deps)) {
    registerGet(server, dialect);
    registerScan(server, dialect);
    registerOpen(server, deps, dialect);
    registerJoinPath(server, dialect);
    registerFindings(server, dialect);
    registerSetVerdict(server, deps, dialect);
  }
}

function registerGet(server: MCPServer, dialect: MapDialect) {
  const name = toolNames(dialect);
  const { item } = dialect.words;

  server.tool(
    name('get'),
    dialect.words.get,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z
        .string()
        .optional()
        .describe(`Only this ${item} and its neighbours, within hops`),
      hops: z.number().int().min(1).max(3).default(1).describe('How far out from collectionName'),
      minTier: z
        .enum(['verified', 'likely', 'possible'])
        .default('likely')
        .describe('The weakest tier to include'),
      includeFields: z
        .boolean()
        .default(false)
        .describe(
          dialect.prefix === 'mongodb'
            ? "Each collection's fields and types, from its stored schema"
            : "Each table's columns and their declared types"
        )
    },
    async ({ connectionId, dbName, collectionName, hops, minTier, includeFields }) => {
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      const map = await access.map();
      const sql = dialect.prefix !== 'mongodb';
      const scope = collectionName ? neighbourhood(map, collectionName, hops) : null;
      const relationships = (scope?.relationships ?? map.relationships)
        .filter((r) => r.verdict !== 'dismissed')
        .filter((r) => r.verdict === 'confirmed' || TIER_RANK[r.tier] <= TIER_RANK[minTier])
        .map((r) => ({
          id: r.id,
          from: dialect.label(r.source),
          to: dialect.label(r.target),
          tier: r.tier,
          score: r.score,
          verdict: r.verdict,
          origin: r.origin,
          evidence:
            r.origin === 'catalog'
              ? ['ok: The database declares this foreign key, so every value has its row']
              : evidenceLines(r, { sql }).map((line) => `${line.outcome}: ${line.text}`),
          ...(r.tier !== 'verified' && whyNotVerified(r)
            ? { whyNotVerified: whyNotVerified(r) }
            : {}),
          ...dialect.joinOf(r, dbName)
        }));
      const collections = map.collections
        .filter((c) => !scope || scope.names.has(c.name))
        .map((c) => ({
          name: c.name,
          kind: c.kind,
          ...(c.group !== undefined ? { schema: c.group } : {}),
          ...(c.partitions !== undefined ? { partitions: c.partitions } : {}),
          ...(c.documents !== undefined ? { documents: c.documents } : {}),
          status: c.status,
          ...(c.gap ? { gap: c.gap } : {}),
          ...(includeFields
            ? {
                fields: c.fields.map((f) => ({
                  path: f.path,
                  type: f.type,
                  optional: f.optional
                }))
              }
            : {})
        }));
      const scan = map.scan
        ? {
            status: map.scan.status,
            startedAt: map.scan.startedAt,
            ...(map.scan.finishedAt ? { finishedAt: map.scan.finishedAt } : {}),
            collectionsDone: map.scan.progress.collectionsDone,
            collectionsTotal: map.scan.progress.collectionsTotal,
            remaining: map.scan.remaining,
            gaps: map.scan.gaps.map((g) =>
              g.collection ? `${g.collection}: ${g.message}` : g.message
            ),
            ...(map.scan.error ? { error: map.scan.error.message } : {})
          }
        : null;
      const note = !map.scan
        ? dialect.noScanNote
        : map.scan.status === 'running'
          ? sql
            ? `A scan is checking the likely lines. Call ${name('get')} again for the result.`
            : 'A scan is running. The references found so far are here; call again for more.'
          : undefined;
      return text({
        database: dbName,
        ...(note ? { note } : {}),
        scan,
        collections,
        relationships
      });
    }
  );
}

function registerScan(server: MCPServer, dialect: MapDialect) {
  const name = toolNames(dialect);

  server.tool(
    name('scan'),
    dialect.words.scan,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      sampleSize: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .default(DEFAULT_SCAN_OPTIONS.sampleSize)
        .describe(
          dialect.prefix === 'mongodb'
            ? 'Documents sampled per collection'
            : 'Distinct values checked per line'
        ),
      resume: z
        .boolean()
        .default(false)
        .describe(
          dialect.prefix === 'mongodb'
            ? 'Continue the stopped scan'
            : `Ignored: a ${dialect.engineName} scan starts again from the first line`
        )
    },
    async ({ connectionId, dbName, sampleSize, resume }) => {
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      const started = await access.startScan(
        {
          ...DEFAULT_SCAN_OPTIONS,
          sampleSize
        },
        resume
      );
      return text({
        scanId: started.scanId,
        alreadyRunning: started.alreadyRunning,
        message: started.alreadyRunning
          ? `A scan of this database is already running. Call ${name('get')} for its progress.`
          : `The scan started. Call ${name('get')} for its progress and the ${
              dialect.prefix === 'mongodb' ? 'references it finds' : 'lines it moves'
            }.`
      });
    }
  );
}

function registerOpen(server: MCPServer, deps: MCPToolContext, dialect: MapDialect) {
  const name = toolNames(dialect);
  const { item } = dialect.words;

  server.tool(
    name('open'),
    dialect.words.open,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z.string().optional().describe(`Select this ${item}`),
      relationshipId: z.string().optional().describe('Select this relationship')
    },
    async ({ connectionId, dbName, collectionName, relationshipId }) => {
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      // A SQLite map is named by its profile, as the sidebar names it.
      const profileName =
        dialect.prefix === 'sqlite'
          ? await deps.profileService
              .get(connectionId)
              .then((view) => (view.providerId === 'sqlite' ? view.name : undefined))
              .catch(() => undefined)
          : undefined;
      const opened = await deps.workspaceModel.openDatabaseMapTab({
        connectionId,
        dbName,
        title: `Map: ${profileName ?? dbName}`,
        ...(collectionName ? { selectedCollection: collectionName } : {}),
        source: 'mcp'
      });
      setMCPActivityContext({ tabId: opened.tab.id });
      if (collectionName || relationshipId) {
        broadcastEvent({
          type: 'databaseMap:focus',
          payload: {
            tabId: opened.tab.id,
            ...(collectionName ? { collection: collectionName } : {}),
            ...(relationshipId ? { relationshipId } : {})
          }
        });
      }
      return text({
        tabId: opened.tab.id,
        message: opened.existed
          ? 'The map was already open; it is in front now.'
          : 'Opened the map.'
      });
    }
  );
}

function registerJoinPath(server: MCPServer, dialect: MapDialect) {
  const name = toolNames(dialect);
  const { item } = dialect.words;

  server.tool(
    name('join_path'),
    dialect.words.joinPath,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      fromCollection: z
        .string()
        .describe(
          dialect.prefix === 'mongodb'
            ? 'The collection the pipeline runs on'
            : 'The table the join starts from'
        ),
      toCollection: z.string().describe(`The ${item} to reach`),
      maxHops: z.number().int().min(1).max(4).default(3).describe('The longest chain to try')
    },
    async ({ connectionId, dbName, fromCollection, toCollection, maxHops }) => {
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      const map = await access.map();
      const usable = map.relationships.filter(
        (r) => r.verdict !== 'dismissed' && (r.verdict === 'confirmed' || r.tier !== 'possible')
      );
      const steps = findJoinPath(usable, fromCollection, toCollection, maxHops);
      if (!steps) {
        return text({
          path: null,
          message: map.scan
            ? `No chain of at most ${maxHops} ${
                dialect.prefix === 'mongodb' ? 'references' : 'lines'
              } joins ${fromCollection} to ${toCollection} on the map.`
            : 'No scan yet: the map has no references. Call mongodb_map_scan first.'
        });
      }
      return text({
        path: steps.map((step) => ({
          ...describe(dialect, step.relationship),
          walked: step.direction,
          joins: step.to
        })),
        ...dialect.pathOf(fromCollection, steps, dbName),
        note: 'Text only. Nothing was run.'
      });
    }
  );
}

function registerFindings(server: MCPServer, dialect: MapDialect) {
  const name = toolNames(dialect);

  server.tool(
    name('findings'),
    dialect.words.findings,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      kind: z
        .enum(FINDING_KINDS as unknown as [string, ...string[]])
        .optional()
        .describe('Only this kind'),
      includeHidden: z.boolean().default(false).describe('Also the findings the user hid')
    },
    async ({ connectionId, dbName, kind, includeHidden }) => {
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      const map = await access.map();
      const findings = map.findings
        .filter((f) => includeHidden || !f.hidden)
        .filter((f) => !kind || f.kind === kind)
        .map((f) => ({
          id: f.id,
          kind: f.kind,
          group: FINDING_GROUP[f.kind],
          title: FINDING_KIND_LABEL[f.kind],
          subject: findingSubject(f),
          text: findingText(f),
          ...('sql' in f && typeof f.sql === 'string' ? { sql: f.sql } : {}),
          ...(f.hidden ? { hidden: true } : {})
        }));
      return text({
        database: dbName,
        ...(map.scan ? {} : { note: 'No scan yet: call mongodb_map_scan first.' }),
        findings
      });
    }
  );
}

function registerSetVerdict(server: MCPServer, deps: MCPToolContext, dialect: MapDialect) {
  const name = toolNames(dialect);
  const { item } = dialect.words;
  const { databaseMapModel } = deps;

  server.tool(
    name('set_verdict'),
    dialect.words.setVerdict,
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      action: z.enum(['confirm', 'dismiss', 'clear', 'add']).describe('What to do'),
      relationshipId: z.string().optional().describe('For confirm, dismiss and clear'),
      fromCollection: z.string().optional().describe(`For add: the ${item} holding the field`),
      fromField: z
        .string()
        .optional()
        .describe(
          dialect.prefix === 'mongodb'
            ? 'For add: the field, in dot notation'
            : 'For add: the column'
        ),
      toCollection: z.string().optional().describe(`For add: the ${item} it points at`),
      toField:
        dialect.prefix === 'mongodb'
          ? z.string().default('_id').describe(dialect.words.toField)
          : z.string().optional().describe(dialect.words.toField),
      note: z.string().max(500).optional().describe('For add: why, in a sentence the user reads')
    },
    async (args, extra) => {
      const { connectionId, dbName, action } = args;
      const access = await dialect.access(connectionId, dbName);
      if (isAnswer(access)) return access;
      const mcpClient = getSessionClient(extra?.sessionId)?.clientName;
      if (action === 'add') {
        if (!args.fromCollection || !args.fromField || !args.toCollection || !args.toField) {
          return failure(
            dialect.prefix === 'mongodb'
              ? 'add needs fromCollection, fromField and toCollection.'
              : 'add needs fromCollection, fromField, toCollection and toField.'
          );
        }
        let added: Awaited<ReturnType<typeof access.add>>;
        try {
          added = await access.add({
            source: { collection: args.fromCollection, path: args.fromField },
            target: { collection: args.toCollection, path: args.toField },
            ...(args.note ? { note: args.note } : {}),
            ...(mcpClient ? { mcpClient } : {}),
            ...(extra?.signal ? { signal: extra.signal } : {})
          });
        } catch (error) {
          // A refused line (a column a key holds, a column not on the map) is an answer.
          if (error instanceof TRPCError && error.code === 'BAD_REQUEST') {
            return failure(error.message);
          }
          throw error;
        }
        if (!added) return failure('The relationship was not saved.');
        return text({
          relationship: describe(dialect, added),
          ...(added.evidence?.values
            ? {
                checked: {
                  tested: added.evidence.values.tested,
                  matched: added.evidence.values.matched
                }
              }
            : {}),
          message:
            added.origin === 'catalog'
              ? 'The database declares this foreign key already; nothing was stored.'
              : 'Added. It counts as likely until the user confirms it.'
        });
      }
      if (!args.relationshipId) return failure(`${action} needs a relationshipId.`);
      if (args.relationshipId.startsWith('catalog:')) {
        return failure('A declared foreign key takes no verdict: the database holds it.');
      }
      const updated = await databaseMapModel.setVerdict({
        connectionId,
        dbName,
        relationshipId: args.relationshipId,
        verdict: action === 'confirm' ? 'confirmed' : action === 'dismiss' ? 'dismissed' : null,
        origin: 'mcp',
        ...(mcpClient ? { mcpClient } : {})
      });
      if (!updated) {
        return failure(`Relationship ${args.relationshipId} is not on this database's map.`);
      }
      return text({
        relationship: describe(dialect, updated),
        message:
          action === 'clear'
            ? 'The verdict is cleared; the scan decides again.'
            : 'Saved. The user sees that an assistant decided it, and can undo it.'
      });
    }
  );
}
