import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { broadcastEvent } from '@sidecar/platform/eventBus';
import { logger } from '@sidecar/platform/logger';
import { encryptSecretV2, secretAAD } from '@sidecar/platform/secrets/fieldEncryption';
import { KVRepository } from '@sidecar/platform/storage/repositories/kvRepository';
import { rejection } from '@tests/helpers/rejection';
import { testRootKey } from '@tests/helpers/secrets';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

describe('system router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('system');
  });

  afterEach(() => app.cleanup());

  // getMetrics was removed in bf5a7ee — the RAM indicator crashed the sidecar.

  describe('log', () => {
    // Each level reaches the sidecar's logger at that level, with the renderer named as the
    // source; an unknown level is written at info.
    const spies = () =>
      Object.fromEntries(
        (['debug', 'info', 'warn', 'error'] as const).map((level) => [
          level,
          spyOn(logger, level).mockImplementation(() => {})
        ])
      ) as Record<'debug' | 'info' | 'warn' | 'error', ReturnType<typeof spyOn>>;

    it.each([
      ['debug', 'debug'],
      ['warn', 'warn'],
      ['error', 'error'],
      ['info', 'info'],
      ['unknown', 'info']
    ] as const)('writes level %s at %s, from the renderer', async (level, written) => {
      const logged = spies();
      try {
        await app.caller.system.log({ level, message: `${level} message` });
        expect(logged[written]).toHaveBeenCalledWith({ source: 'renderer' }, `${level} message`);
        for (const [other, spy] of Object.entries(logged)) {
          if (other !== written) expect(spy).not.toHaveBeenCalled();
        }
      } finally {
        for (const spy of Object.values(logged)) spy.mockRestore();
      }
    });

    it('keeps the context, with the renderer as the source', async () => {
      const logged = spies();
      try {
        await app.caller.system.log({
          level: 'info',
          message: 'with context',
          context: { component: 'sidebar', action: 'click', source: 'forged' }
        });
        expect(logged.info).toHaveBeenCalledWith(
          { component: 'sidebar', action: 'click', source: 'renderer' },
          'with context'
        );
      } finally {
        for (const spy of Object.values(logged)) spy.mockRestore();
      }
    });
  });

  describe('getVersion', () => {
    it('answers the version the sidecar was built with', async () => {
      const version = await app.caller.system.getVersion();
      expect(version).toMatch(/^\d+\.\d+\.\d+/);
    });
  });

  describe('getSecretsStatus', () => {
    /** A value sealed under a key this launch does not have. */
    const otherMachine = (aad: string) =>
      encryptSecretV2('from-another-machine', testRootKey(2), aad);

    it('does not count a licence value no key opens, so the drawer does not read partial', async () => {
      const licenseKey = otherMachine(secretAAD('license', 'license_key', 'licenseKey', 1));
      app.sqlite
        .query('INSERT INTO license (id, tier, license_key, updated_at) VALUES (1, ?, ?, ?)')
        .run('pro', licenseKey, Date.now());

      expect(await app.caller.system.getSecretsStatus()).toMatchObject({
        state: 'keychain',
        source: 'keychain',
        unreadableSecrets: 0
      });
    });

    it('counts a connection password no key opens', async () => {
      // The other half: the count is live, so a test that only saw zero could not tell a skipped
      // licence row from a count that never runs.
      const id = seedConnection(app, { name: 'c', uri: 'mongodb://localhost:27017' });
      const password = otherMachine(secretAAD('connections', 'auth_config', 'password', id));
      app.sqlite
        .query('UPDATE connections SET auth_config = ? WHERE id = ?')
        .run(JSON.stringify({ password }), id);

      expect((await app.caller.system.getSecretsStatus()).unreadableSecrets).toBe(1);
    });

    it('counts a password a sweep did not take out of a URI, so the drawer does not claim the keychain', async () => {
      expect((await app.caller.system.getSecretsStatus()).pendingSecrets).toBe(0);
      seedConnection(app, { name: 'old', uri: 'mongodb://app:hunter2@localhost:27017' });

      const status = await app.caller.system.getSecretsStatus();
      expect(status).toMatchObject({ state: 'keychain', source: 'keychain', unreadableSecrets: 0 });
      expect(status.pendingSecrets).toBeGreaterThan(0);
    });
  });

  describe('getLogPath', () => {
    it('names the log file inside the logs directory it also reports', async () => {
      const { logPath, logsDir } = await app.caller.system.getLogPath();
      expect(logsDir.length).toBeGreaterThan(0);
      expect(logPath.startsWith(logsDir)).toBe(true);
      expect(logPath.endsWith('app.log')).toBe(true);
    });
  });

  /**
   * `getLogs` reads the real per-user log file (`appPaths.logs` is resolved at module load), so
   * these cases check only what holds whatever that file holds. The paging rules run against a
   * file of a known size in `src/sidecar/system/__tests__/logTail.unit.test.ts`.
   */
  describe('getLogs', () => {
    it('returns the documented shape, and never throws on a missing file', async () => {
      const result = await app.caller.system.getLogs({});
      expect(typeof result.content).toBe('string');
      expect(typeof result.totalSize).toBe('number');
      expect(typeof result.readFrom).toBe('number');
      expect(result.totalSize).toBeGreaterThanOrEqual(0);
    });

    it('never hands back more than maxBytes', async () => {
      const result = await app.caller.system.getLogs({ maxBytes: 2048 });
      expect(Buffer.byteLength(result.content, 'utf8')).toBeLessThanOrEqual(2048);
    });

    it('answers empty rather than negative slices once the offset passes the file', async () => {
      const result = await app.caller.system.getLogs({ maxBytes: 1024, offset: 1_000_000_000 });
      expect(result.content).toBe('');
    });

    it('refuses a window outside the 1 KB – 1 MB bounds', async () => {
      // The bounds keep a renderer bug from asking the sidecar to read a whole 9 MB log into a
      // tRPC response.
      const tooSmall = await rejection(app.caller.system.getLogs({ maxBytes: 1023 }));
      expect(tooSmall).toBeDefined();
      const tooBig = await rejection(app.caller.system.getLogs({ maxBytes: 1_048_577 }));
      expect(tooBig).toBeDefined();
      const negativeOffset = await rejection(
        app.caller.system.getLogs({ maxBytes: 2048, offset: -1 })
      );
      expect(negativeOffset).toBeDefined();
    });
  });

  describe('file access', () => {
    const scratch: string[] = [];
    const tempPath = (ext: string) => {
      const file = join(tmpdir(), `system-router-${Date.now()}-${Math.random()}.${ext}`);
      scratch.push(file);
      return file;
    };

    afterEach(() => {
      for (const file of scratch.splice(0)) {
        try {
          unlinkSync(file);
        } catch {}
      }
    });

    /** The routes take a dialog grant, never a path. */
    const write = (path: string, content: string) =>
      app.caller.system.writeFile({ grant: app.grant(path, 'write'), content });
    const read = (path: string) => app.caller.system.readFile({ grant: app.grant(path, 'read') });

    it('round-trips a text file — the theme import/export path', async () => {
      const path = tempPath('json');
      await write(path, '{"name":"Solarized"}');
      const back = await read(path);
      expect(back.content).toBe('{"name":"Solarized"}');
    });

    it('round-trips non-ASCII text as UTF-8', async () => {
      const path = tempPath('txt');
      await write(path, 'Ліві — 表 — ✓');
      expect((await read(path)).content).toBe('Ліві — 表 — ✓');
    });

    /**
     * A leading byte-order mark is dropped. The one production caller hands this straight to
     * `JSON.parse`, which refuses a BOM — so a theme file saved by Notepad or by PowerShell's
     * `Set-Content -Encoding utf8` failed to import with "Unexpected token", naming a character
     * that renders as nothing.
     *
     * The mark is built from its code point rather than written literally: a BOM in this file
     * would be invisible to anyone reading the test, which is the property that made the bug
     * hard to see in the first place.
     */
    it('drops a leading byte-order mark so the content parses as JSON', async () => {
      const BOM = String.fromCharCode(0xfeff);
      const path = tempPath('json');
      await write(path, `${BOM}{"name":"Solarized"}`);

      const back = await read(path);

      expect(back.content).toBe('{"name":"Solarized"}');
      expect(() => JSON.parse(back.content)).not.toThrow();
    });

    /** …only a LEADING one. A U+FEFF inside the text is content and has to survive. */
    it('keeps a U+FEFF that is not at the start', async () => {
      const BOM = String.fromCharCode(0xfeff);
      const path = tempPath('txt');
      await write(path, `a${BOM}b`);

      expect((await read(path)).content).toBe(`a${BOM}b`);
    });

    it('overwrites rather than appending', async () => {
      const path = tempPath('txt');
      await write(path, 'first');
      await write(path, 'second');
      expect((await read(path)).content).toBe('second');
    });

    it('writes a base64 payload back to the exact bytes', async () => {
      // The export path for a binary artefact, where a UTF-8 round trip would corrupt it.
      const path = tempPath('bin');
      const bytes = Buffer.from([0x00, 0xff, 0x10, 0x89, 0x50, 0x4e, 0x47]);
      await app.caller.system.writeBinaryFile({
        grant: app.grant(path, 'write'),
        base64: bytes.toString('base64')
      });
      expect(readFileSync(path).equals(bytes)).toBe(true);
    });

    it('fails loudly when the file is not there, instead of answering empty', async () => {
      const error = await rejection(read(join(tmpdir(), 'system-router-does-not-exist.json')));
      expect(error.message).toStartWith('ENOENT: no such file or directory');
    });

    /**
     * The `system` part of the grant rules: a path the renderer sends, an unknown grant, a grant of
     * another purpose and a used write grant fail before any file access and create no file.
     */
    describe('a refused file access', () => {
      /** A refusal is BAD_REQUEST with the grant store's reason, which names no path. */
      const refused = async (promise: Promise<unknown>, reason: string, path: string) => {
        const error = await rejection<{ code: string; message: string }>(promise);
        expect(error.code).toBe('BAD_REQUEST');
        expect(error.message).toBe(reason);
        expect(error.message).not.toContain(path);
      };

      it('refuses a path in place of a grant, and a path beside one, and creates no file', async () => {
        const path = tempPath('txt');
        await rejection(app.caller.system.writeFile({ path, content: 'x' } as never));
        // The input is strict: a path beside a grant is refused too, and the grant is not used.
        const grant = app.grant(path, 'write');
        await rejection(app.caller.system.writeFile({ grant, path, content: 'x' } as never));
        expect(existsSync(path)).toBe(false);
        await app.caller.system.writeFile({ grant, content: 'x' });
        unlinkSync(path);
        await rejection(app.caller.system.writeBinaryFile({ path, base64: 'eA==' } as never));
        expect(existsSync(path)).toBe(false);
        writeFileSync(path, 'secret');
        await rejection(app.caller.system.readFile({ path } as never));
      });

      it('refuses an unknown grant, and creates no file', async () => {
        const path = tempPath('txt');
        app.grant(path, 'write');
        await refused(
          app.caller.system.writeFile({ grant: 'not-a-grant', content: 'x' }),
          'The file grant is not known',
          path
        );
        expect(existsSync(path)).toBe(false);
      });

      it('refuses a grant of another purpose, and creates no file', async () => {
        const path = tempPath('txt');
        const other = 'The file grant is for another purpose';
        await refused(
          app.caller.system.writeFile({ grant: app.grant(path, 'read'), content: 'x' }),
          other,
          path
        );
        await refused(
          app.caller.system.writeBinaryFile({
            grant: app.grant(path, 'directory'),
            base64: 'eA=='
          }),
          other,
          path
        );
        expect(existsSync(path)).toBe(false);
        writeFileSync(path, 'secret');
        await refused(app.caller.system.readFile({ grant: app.grant(path, 'write') }), other, path);
      });

      it('uses a write grant once', async () => {
        const path = tempPath('txt');
        const grant = app.grant(path, 'write');
        await app.caller.system.writeFile({ grant, content: 'first' });
        await refused(
          app.caller.system.writeFile({ grant, content: 'second' }),
          'The file grant was used',
          path
        );
        await refused(
          app.caller.system.writeBinaryFile({ grant, base64: 'eA==' }),
          'The file grant was used',
          path
        );
        expect(readFileSync(path, 'utf-8')).toBe('first');
      });
    });
  });

  describe('kv', () => {
    // The renderer owns one key, `lastSeenVersion`.
    it('answers null for a key that was never set', async () => {
      expect(await app.caller.system.kvGet({ key: 'lastSeenVersion' })).toBeNull();
    });

    it('stores and reads lastSeenVersion back', async () => {
      await app.caller.system.kvSet({ key: 'lastSeenVersion', value: '2.0.0' });
      expect(await app.caller.system.kvGet({ key: 'lastSeenVersion' })).toBe('2.0.0');
    });

    it('overwrites an existing key', async () => {
      await app.caller.system.kvSet({ key: 'lastSeenVersion', value: '1.0.0' });
      await app.caller.system.kvSet({ key: 'lastSeenVersion', value: '2.0.0' });
      expect(await app.caller.system.kvGet({ key: 'lastSeenVersion' })).toBe('2.0.0');
    });

    it('keeps an empty string, which is not the same as unset', async () => {
      await app.caller.system.kvSet({ key: 'lastSeenVersion', value: '' });
      expect(await app.caller.system.kvGet({ key: 'lastSeenVersion' })).toBe('');
    });

    /**
     * Each key space has one owner. A later start reads `startup.served` to choose the store, and
     * the Database Map keeps its hidden findings under `databaseMap.hiddenFindings:*`. A renderer
     * read or write of either key is refused at input, and the stored value stays as it was.
     */
    it.each([
      'startup.served',
      'startup.anything',
      'databaseMap.hiddenFindings:x',
      'sidebar.width'
    ])('refuses %s for both routes and leaves a stored value unchanged', async (key) => {
      const owner = new KVRepository(app.db);
      await owner.set(key, 'owner-value');

      const writeError = await rejection(
        app.caller.system.kvSet({ key: key as never, value: 'x' })
      );
      expect(writeError?.message).toContain('lastSeenVersion');
      const readError = await rejection(app.caller.system.kvGet({ key: key as never }));
      expect(readError?.message).toContain('lastSeenVersion');

      expect(await owner.get(key)).toBe('owner-value');
    });
  });

  /**
   * The SSE stream every renderer window holds open — and nothing drove it before.
   *
   * It is the transport for every toast, operation row and cache invalidation the sidecar
   * pushes, so a break here is silent: the app keeps working and simply stops updating itself.
   * The generator is pulled directly; `next()` is what registers the event-bus subscriber, so
   * each case starts the pull BEFORE broadcasting.
   *
   * **The event bus is a process-wide singleton and `test:integration` shares one process**, so
   * a stream opened here also receives whatever the other 46 files are broadcasting — an
   * `operation:removed` from a query execution three files away is what made the first draft of
   * these cases fail. Every one of them therefore tags its own events with a unique marker and
   * pulls past anything else. That is not a workaround: it is what the renderer does too, since
   * one window's stream carries every other window's events as well.
   *
   * The 9-second keep-alive is NOT covered, for the same reason. It fires only on a tick that
   * finds the queue empty, and on a shared bus there is no way to guarantee an idle window — a
   * test for it would pass or fail on what the rest of the suite happened to be doing.
   */
  describe('onTaskEvent', () => {
    let marker = 0;
    /** A `toast:show` no other test file can produce. */
    const mine = (tag: string) => ({
      type: 'toast:show' as const,
      payload: { message: `system-test-${++marker}-${tag}`, level: 'info' as const }
    });
    const isMine = (event: unknown): boolean =>
      typeof (event as { payload?: { message?: unknown } })?.payload?.message === 'string' &&
      (event as { payload: { message: string } }).payload.message.startsWith('system-test-');

    /**
     * Collect `count` of THIS case's events, starting from a pull already in flight and
     * ignoring the rest of the suite's traffic. Bounded so a broken stream fails rather
     * than hangs to the timeout.
     */
    async function collectMine(
      iterator: AsyncIterator<unknown>,
      inFlight: Promise<IteratorResult<unknown>>,
      count: number
    ): Promise<unknown[]> {
      const found: unknown[] = [];
      let next = await inFlight;
      for (let pulls = 0; pulls < 50; pulls++) {
        if (next.done) break;
        if (isMine(next.value)) {
          found.push(next.value);
          if (found.length === count) break;
        }
        next = await iterator.next();
      }
      return found;
    }

    it('delivers a broadcast event to a live subscriber', async () => {
      const stream = await app.caller.system.onTaskEvent();
      const iterator = stream[Symbol.asyncIterator]();
      const pending = iterator.next();
      const event = mine('single');
      broadcastEvent(event);

      expect(await collectMine(iterator, pending, 1)).toEqual([event]);

      await iterator.return?.();
    });

    it('delivers events in order, and drains a burst queued before the next pull', async () => {
      // Two events broadcast back to back reach a subscriber awaiting ONE of them: the queue is
      // what stops the second from being dropped, and the order is what stops a toast from
      // arriving after the invalidation that supersedes it.
      const stream = await app.caller.system.onTaskEvent();
      const iterator = stream[Symbol.asyncIterator]();
      const pending = iterator.next();
      const first = mine('burst-a');
      const second = mine('burst-b');
      broadcastEvent(first);
      broadcastEvent(second);

      expect(await collectMine(iterator, pending, 2)).toEqual([first, second]);

      await iterator.return?.();
    });

    it('unsubscribes from the event bus once the consumer stops pulling', async () => {
      // The `finally` is what stops a closed window's generator from holding a subscriber (and
      // a 9-second interval) alive for the rest of the process.
      const stream = await app.caller.system.onTaskEvent();
      const iterator = stream[Symbol.asyncIterator]();
      const pending = iterator.next();
      const dropped = mine('before-close');
      broadcastEvent(dropped);
      await pending;
      await iterator.return?.();

      // A fresh stream receives its OWN event, and never the closed stream's — which could only
      // arrive if the first generator were still queueing into a subscriber nobody reads.
      const next = await app.caller.system.onTaskEvent();
      const nextIterator = next[Symbol.asyncIterator]();
      const nextPending = nextIterator.next();
      const expected = mine('after-close');
      broadcastEvent(expected);

      const seen = await collectMine(nextIterator, nextPending, 1);
      expect(seen).toEqual([expected]);

      await nextIterator.return?.();
    });
  });
});
