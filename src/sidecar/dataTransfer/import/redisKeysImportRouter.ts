/**
 * The route of Import keys:
 * `preview` reads the file only, `prepare` reviews the import with its token, and `start` runs it.
 * A read-only profile is refused before any key is read.
 *
 * Replace mode always asks, with the count of the file's keys that exist now (`import-replace`);
 * skip mode asks only on a write-protected profile. The token is bound to the connection, the
 * database, the mode and the file's size and time, so a file that changed after the review is
 * refused, and a token of an import never reviews a console write.
 */
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import type {
  RedisImportMode,
  RedisImportPreview,
  RedisImportReview
} from '@shared/providers/redis/redisKeysImport';
import { RD_DATABASE } from '@shared/providers/redis/redisLimits';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { RedisArgument, RedisReply } from '../../providers/redis/client/redisReplies';
import type { RedisRunProfile } from '../../providers/redis/run/redisConsoleRun';
import { parseImportLine } from '../../providers/redis/transfer/redisKeysImportLines';
import { READ_ONLY_TEXT } from '../../providers/sql/writes/sqlWriteRules';
import type { CommandWriteReviewBinding, WriteReviews } from '../../providers/writes/writeReviews';
import { requireWriteReview } from '../../query/providerWriteReview';
import { procedure, router } from '../../trpc';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import { type RedisKeysImportDeps, startRedisKeysImport } from './redisKeysImport';
import { checkImportFile, importFileLines } from './redisKeysImportFile';

const NOT_REDIS_IMPORT_TEXT = 'Import keys needs a Redis connection.';
/** A token that ran out, a file that changed or a profile edit: the review is no longer good. */
const FILE_CHANGED_TEXT =
  'The review ran out, or the file or the connection changed. Start the import again.';
const NO_IMPORT_REVIEW_TEXT = 'This import needs no confirmation. Start it again.';

/** The count of keys that exist stops here: the confirm then says "at least". */
const COUNT_KEYS = 1_000_000;
const COUNT_MS = 20_000;
const COUNT_BATCH = 200;

export interface RedisKeysImportRouterDeps extends RedisKeysImportDeps {
  dialogGrants: GrantRedeemer;
  writeReviews: Pick<WriteReviews, 'prepare' | 'consume'>;
  providerOf(connectionId: string): Promise<string | undefined>;
  runProfile(connectionId: string): Promise<RedisRunProfile>;
}

const base = {
  connectionId: z.string().min(1),
  database: z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max),
  grant: z.string()
};
const mode = z.enum(['skip', 'replace']);

/** The binding of an import's token: the profile, the database, the mode and the file's facts. */
async function bindingOf(
  profile: RedisRunProfile,
  database: number,
  importMode: RedisImportMode,
  filePath: string,
  reasons: readonly string[]
): Promise<CommandWriteReviewBinding> {
  const { size, mtimeMs } = await stat(filePath);
  return {
    engine: 'command',
    tabId: null,
    requestRevision: null,
    subject: `import-keys:${importMode}`,
    requestDigest: createHash('sha256')
      .update(JSON.stringify([importMode, database, filePath, size, mtimeMs]))
      .digest('hex'),
    connectionId: profile.id,
    database: String(database),
    configRevision: profile.target.revision,
    reasons: [...reasons].sort().join(',')
  };
}

const reasonsOf = (importMode: RedisImportMode) =>
  importMode === 'replace' ? ['import-replace'] : [];

/** The count of the replace review: keys that exist, keys the server would not check, keys read. */
export type RedisExistingCount = Pick<
  RedisImportReview,
  'existing' | 'unknown' | 'refusal' | 'checked' | 'counted'
>;

/**
 * How many of the file's keys exist now: `EXISTS` in pipelines of 200. A key whose
 * EXISTS the server refuses is `unknown`, never absent, so the confirm never names too few keys.
 * A line that is not a key line is never written, and is not counted.
 */
export async function countExistingKeys(
  pipeline: (commands: RedisArgument[][]) => Promise<RedisReply[]>,
  filePath: string,
  startedAt: number,
  now: () => number = Date.now,
  maxKeys = COUNT_KEYS
): Promise<RedisExistingCount> {
  let existing = 0;
  let unknown = 0;
  let refusal: string | null = null;
  let checked = 0;
  let batch: Uint8Array[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const replies = await pipeline(batch.map((key) => ['EXISTS', key] as RedisArgument[]));
    for (const reply of replies) {
      if (reply.kind === 'error') {
        unknown++;
        refusal ??= new TextDecoder().decode(reply.bytes).split(' ', 1)[0] || 'ERR';
      } else if (reply.kind !== 'integer') unknown++;
      else if (reply.text !== '0') existing++;
    }
    checked += batch.length;
    batch = [];
  };
  for await (const read of importFileLines(filePath)) {
    if ('bad' in read) continue;
    const parsed = parseImportLine(read.text);
    if (parsed.kind !== 'key') continue;
    // The bound is read at the next key line, so a file of exactly the bound counts whole.
    if (checked + batch.length >= maxKeys || now() - startedAt > COUNT_MS) {
      await flush();
      return { existing, unknown, refusal, checked, counted: 'part' };
    }
    batch.push(parsed.record.key);
    if (batch.length >= COUNT_BATCH) await flush();
  }
  await flush();
  return { existing, unknown, refusal, checked, counted: 'all' };
}

export function createRedisKeysImportRouter(deps: RedisKeysImportRouterDeps) {
  /** The profile of a Redis connection this build runs, or the route's refusal. */
  const profileOf = async (connectionId: string): Promise<RedisRunProfile> => {
    const providerId = await deps.providerOf(connectionId).catch(() => undefined);
    if (providerId !== 'redis') {
      throw new TRPCError({ code: 'NOT_FOUND', message: NOT_REDIS_IMPORT_TEXT });
    }
    return deps.runProfile(connectionId);
  };
  /** A profile that may write, or the refusal. */
  const writable = async (connectionId: string): Promise<RedisRunProfile> => {
    const profile = await profileOf(connectionId);
    if (profile.target.config.accessMode === 'read-only') {
      throw new TRPCError({ code: 'FORBIDDEN', message: READ_ONLY_TEXT });
    }
    return profile;
  };
  /** The file's checks; a refusal answers its own words. */
  const checked = async (filePath: string) => {
    const check = await checkImportFile(filePath);
    if ('refusal' in check) throw new TRPCError({ code: 'BAD_REQUEST', message: check.refusal });
    return check;
  };

  /** How many of the file's keys exist now, on a short lease. */
  const existingOf = async (
    profile: RedisRunProfile,
    database: number,
    filePath: string,
    operationId: string
  ): Promise<RedisExistingCount> => {
    const startedAt = Date.now();
    const lease = await deps.connections.lease(profile.target, {
      operationId,
      database,
      deadlineAt: startedAt + COUNT_MS + 10_000
    });
    try {
      return await countExistingKeys(
        (commands) => lease.connection.pipeline(commands),
        filePath,
        startedAt
      );
    } finally {
      lease.release();
    }
  };

  return router({
    /** The file's facts and its first keys; nothing is read from the server. */
    preview: procedure
      .input(z.strictObject(base))
      .mutation(async ({ input }): Promise<RedisImportPreview> => {
        const profile = await profileOf(input.connectionId);
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'read');
        const check = await checked(filePath);
        const sample: RedisImportPreview['sample'] = [];
        let header: { server?: unknown; database?: unknown } = {};
        for await (const read of importFileLines(filePath)) {
          if ('bad' in read) continue;
          const parsed = parseImportLine(read.text);
          if (parsed.kind === 'header') header = parsed.header;
          if (parsed.kind !== 'key') continue;
          sample.push({
            key: redisCliQuote(parsed.record.key),
            type: parsed.record.value.type,
            ttlMs: parsed.record.ttlMs
          });
          if (sample.length >= 5) break;
        }
        return {
          fileName: basename(filePath),
          bytes: check.size,
          server: header.server === 'valkey' ? 'valkey' : 'redis',
          database: typeof header.database === 'number' ? header.database : 0,
          keys: check.summary.keys,
          ended: check.summary.ended,
          sample,
          write: profile.target.config.accessMode === 'read-only' ? 'read-only' : 'allowed',
          writeProtected: profile.writeProtection
        };
      }),

    /** The review of an import that needs one, with its token. */
    prepare: procedure
      .input(z.strictObject({ ...base, mode, operationId: z.string().min(1).max(200) }))
      .mutation(async ({ input }): Promise<RedisImportReview> => {
        const profile = await writable(input.connectionId);
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'read');
        const check = await checked(filePath);
        const reasons = reasonsOf(input.mode);
        if (reasons.length === 0 && !profile.writeProtection) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: NO_IMPORT_REVIEW_TEXT });
        }
        const count =
          input.mode === 'replace'
            ? await existingOf(profile, input.database, filePath, input.operationId)
            : { existing: 0, unknown: 0, refusal: null, checked: 0, counted: 'all' as const };
        const { token, expiresAt } = deps.writeReviews.prepare(
          await bindingOf(profile, input.database, input.mode, filePath, reasons)
        );
        return {
          token,
          expiresAt,
          mode: input.mode,
          keys: check.summary.keys,
          ...count,
          reasons,
          reasonLabels: reasons.map((code) => REDIS_REVIEW_LABELS[code as 'import-replace']),
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          database: input.database
        };
      }),

    /** The import, with the token when it needs a review; it answers at once and runs on. */
    start: procedure
      .input(
        z.strictObject({
          ...base,
          mode,
          operationId: z.string().min(1).max(200),
          writeReviewToken: z.string().uuid().optional()
        })
      )
      .mutation(async ({ input }) => {
        const profile = await writable(input.connectionId);
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'read');
        const check = await checked(filePath);
        const reasons = reasonsOf(input.mode);
        if (reasons.length > 0 || profile.writeProtection) {
          const binding = await bindingOf(profile, input.database, input.mode, filePath, reasons);
          try {
            requireWriteReview(deps.writeReviews, input.writeReviewToken, binding);
          } catch (error) {
            const reason = (error as { reason?: string }).reason;
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message:
                reason === 'write-review-invalid' ? FILE_CHANGED_TEXT : (error as Error).message,
              cause: error
            });
          }
        }
        startRedisKeysImport(deps, {
          profile,
          database: input.database,
          mode: input.mode,
          operationId: input.operationId,
          filePath,
          size: check.size,
          source: 'sidebar'
        });
      })
  });
}
