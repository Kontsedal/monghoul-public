/// <reference types="bun-types" />
import { join } from 'node:path';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { type GrantRedeemer, redeemGrant } from '../dataTransfer/grantedPaths';
import { subscribe } from '../platform/eventBus';
import { installChannel } from '../platform/installKind';
import { logger } from '../platform/logger';
import { appPaths } from '../platform/paths';
import { APP_VERSION } from '../platform/version';
import { getTelemetry, preferenceChange, TelemetryEvents } from '../telemetry';
import { procedure, router } from '../trpc';
import { readLogTail } from './logTail';

/**
 * The keys the renderer owns in the key-value store: the only keys `kvGet` and `kvSet` take.
 * Each key space has one owner. The Database Map's `databaseMap.hiddenFindings:*` keys belong to
 * its model, and the startup sequence owns the `startup.*` keys. A route that reads or writes those
 * would give them a second owner, so the input refuses any key that is not on this list.
 */
const RENDERER_KV_KEYS = ['lastSeenVersion'] as const;

const rendererKey = z.enum(RENDERER_KV_KEYS);

export function createSystemRouter(deps: {
  kvRepo: import('../platform/storage/repositories/kvRepository').KVRepository;
  getSecrets: import('../platform/secrets/secrets').SecretsProvider;
  getSecretsMigratedAt: () => Promise<Date | null>;
  getUnreadableSecrets: () => Promise<number>;
  /** Stored values and URI passwords that are not under the root key yet. */
  getPendingSecrets: () => Promise<number>;
  secretsFallback: import('../providers/profile/secretsFallback').SecretsFallback;
  readReleases: import('./releaseNotes').ReleasesReader;
  fetchImage: import('./remoteImages').ImageFetcher;
  getDeviceId: () => Promise<string>;
  getActiveThemeId: () => Promise<string | null>;
  /** The dialog grants: the file routes take one, never a path. */
  dialogGrants: GrantRedeemer;
}) {
  const {
    kvRepo,
    getSecrets,
    getSecretsMigratedAt,
    getUnreadableSecrets,
    getPendingSecrets,
    secretsFallback,
    readReleases,
    fetchImage,
    getDeviceId,
    getActiveThemeId,
    dialogGrants
  } = deps;
  return router({
    getVersion: procedure.query(() => APP_VERSION),

    /**
     * The identity block a support conversation needs, and nothing else. `collectDiagnostics` is
     * the wrong tool: it is an attachment with server logs and operations, which hold collection
     * names. Every field here is a build constant, a coarse platform string or an id this app
     * generated (the device id names the install); no connection, collection, query or home path.
     * It meets the privacy bar of `guides/telemetry-tracking.md`.
     */
    getSupportInfo: procedure.query(async () => ({
      version: APP_VERSION,
      platform: `${process.platform} ${process.arch}`,
      // `ensureDeviceId` is not used here on purpose: reading support info must not be the thing
      // that CREATES an identity. An install that has never needed one reports none.
      deviceId: await getDeviceId(),
      theme: await getActiveThemeId(),
      logPath: join(appPaths.logs, 'app.log')
    })),

    /**
     * Which channel owns this install's updates (Flatpak, the Microsoft Store), or `null` when
     * the app updates itself. The renderer asks before every update check — see
     * `platform/updater.ts`. Read fresh rather than cached at startup: it costs three cheap lookups
     * and cannot go stale.
     */
    installChannel: procedure.query(() => installChannel()),

    /**
     * How the stored credentials are protected, so the app can say so. The renderer gets the key
     * state, the key's source, the count of unreadable values and the last sweep time; the key and
     * its fingerprint never leave the sidecar. The count matters: a database carried back to the
     * machine that wrote it resolves to `keychain`, while every row saved on the other machine
     * stays unreadable, so the state alone would say all is fine.
     */
    getSecretsStatus: procedure.query(async () => {
      const secrets = await getSecrets();
      const fallback = await secretsFallback.mode();
      return {
        state: secrets.state,
        source: secrets.source,
        /**
         * Stored values this launch cannot read, counted at the moment of the call.
         *
         * Not the boot sweep's number. A sweep that THROWS never produces one, and the drawer would
         * then claim normal protection over a database the upgrade failed on. That number also
         * stays positive after the user replaces the last unreadable credential.
         */
        unreadableSecrets: await getUnreadableSecrets(),
        pendingSecrets: await getPendingSecrets(),
        migratedAt: (await getSecretsMigratedAt())?.toISOString() ?? null,
        /**
         * With no credential store only (`secretsFallback.ts`): `ask` before the first choice, then
         * `session` or `stored`, and the stored database passwords a switch to `session` offers to
         * delete. Absent where a key exists or is missing.
         */
        ...(fallback === null
          ? {}
          : { fallback, storedPasswords: secretsFallback.storedPasswords() })
      };
    }),

    /**
     * The published releases down to `from`, newest first, or `null` when GitHub could not be
     * read. The renderer picks and joins the notes; the sidecar makes the network read, because
     * the webview connects only to the app and its sidecar.
     */
    releasesSince: procedure
      .input(z.strictObject({ from: z.string().min(1).max(64) }))
      .query((req) => readReleases(req.input.from)),

    /**
     * A Markdown preview's image from the internet, as a `data:` URL, read when the user clicks
     * Load. The window loads no image from the internet itself (`remoteImages.ts` bounds the read).
     */
    remoteImage: procedure
      .input(z.strictObject({ url: z.string().min(1).max(2048) }))
      .mutation((req) => fetchImage(req.input.url)),

    /** Whether this window asks the question now (`SecretsFallback.claimQuestion`). */
    claimSecretsQuestion: procedure.mutation(async () => ({
      ask: await secretsFallback.claimQuestion()
    })),

    releaseSecretsQuestion: procedure.mutation(() => {
      secretsFallback.releaseQuestion();
    }),

    /** Records the choice on a device with no credential store; can delete the stored passwords. */
    setSecretsFallback: procedure
      .input(
        z.strictObject({
          mode: z.enum(['session', 'stored']),
          deleteStoredPasswords: z.boolean()
        })
      )
      .mutation((req) =>
        secretsFallback
          .choose(req.input.mode, req.input.deleteStoredPasswords)
          .then((answer) => {
            // One of the app's own options, which the privacy policy's preference line covers.
            getTelemetry().track(
              TelemetryEvents.PREFERENCE_CHANGED,
              preferenceChange('remember_passwords', req.input.mode)
            );
            return answer;
          })
          .catch((error) => {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: error instanceof Error ? error.message : String(error)
            });
          })
      ),

    log: procedure
      .input(
        z.object({
          level: z.string(),
          message: z.string(),
          context: z.record(z.string(), z.unknown()).optional()
        })
      )
      .mutation((req) => {
        const logContext = req.input.context
          ? { ...req.input.context, source: 'renderer' }
          : { source: 'renderer' };
        switch (req.input.level) {
          case 'debug':
            logger.debug(logContext, req.input.message);
            break;
          case 'warn':
            logger.warn(logContext, req.input.message);
            break;
          case 'error':
            logger.error(logContext, req.input.message);
            break;
          default:
            logger.info(logContext, req.input.message);
        }
      }),

    getLogs: procedure
      .input(
        z.object({
          maxBytes: z.number().min(1024).max(1_048_576).optional(),
          offset: z.number().min(0).optional()
        })
      )
      .query(async (req) => {
        return readLogTail(
          join(appPaths.logs, 'app.log'),
          req.input.maxBytes ?? 65536,
          req.input.offset ?? 0
        );
      }),

    /**
     * Read a user-chosen text file.
     *
     * A leading UTF-8 byte-order mark is dropped, because its one production caller, the theme
     * import, hands the result to `JSON.parse`, which refuses it. Notepad and PowerShell's
     * `Set-Content -Encoding utf8` write one. The mark is an ENCODING marker, never content, so
     * removing it here costs no caller anything.
     */
    readFile: procedure.input(z.strictObject({ grant: z.string() })).query(async (req) => {
      // The path of a file the user picked in an open dialog. The grant is redeemed before any
      // file access, so a refused one reads nothing.
      const path = redeemGrant(dialogGrants, req.input.grant, 'read');
      const { readFileSync } = await import('node:fs');
      const content = readFileSync(path, 'utf-8');
      const BOM = String.fromCharCode(0xfeff);
      return { content: content.startsWith(BOM) ? content.slice(BOM.length) : content };
    }),

    /**
     * Write a file the user picked in a save dialog. A write grant is used once: a second write
     * with it is refused before any file access, as are a read grant and an unknown one, so a
     * refused write creates no file.
     */
    writeFile: procedure
      .input(z.strictObject({ grant: z.string(), content: z.string() }))
      .mutation(async (req) => {
        const path = redeemGrant(dialogGrants, req.input.grant, 'write');
        const { writeFileSync } = await import('node:fs');
        writeFileSync(path, req.input.content, 'utf-8');
      }),

    writeBinaryFile: procedure
      .input(z.strictObject({ grant: z.string(), base64: z.string() }))
      .mutation(async (req) => {
        const path = redeemGrant(dialogGrants, req.input.grant, 'write');
        const { writeFileSync } = await import('node:fs');
        writeFileSync(path, Buffer.from(req.input.base64, 'base64'));
      }),

    getLogPath: procedure.query(() => {
      return {
        logPath: join(appPaths.logs, 'app.log'),
        logsDir: appPaths.logs
      };
    }),

    kvGet: procedure
      .input(z.object({ key: rendererKey }))
      .query((req) => kvRepo.get(req.input.key)),

    kvSet: procedure
      .input(z.object({ key: rendererKey, value: z.string() }))
      .mutation((req) => kvRepo.set(req.input.key, req.input.value)),

    onTaskEvent: procedure.subscription(async function* ({ signal }) {
      const queue: { type: string; payload?: unknown }[] = [];
      let waiting: (() => void) | null = null;

      const unsubscribe = subscribe((event) => {
        queue.push(event);
        waiting?.();
        waiting = null;
      });

      // Keep SSE alive — Bun's idle timeout closes silent connections
      const heartbeat = setInterval(() => {
        waiting?.();
        waiting = null;
      }, 9000);

      try {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
          } else {
            await new Promise<void>((resolve) => {
              waiting = resolve;
              signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            // Heartbeat woke us with empty queue — send a keep-alive event
            if (queue.length === 0 && !signal?.aborted) {
              yield { type: 'heartbeat' };
            }
          }
        }
      } finally {
        clearInterval(heartbeat);
        unsubscribe();
      }
    })
  });
}
