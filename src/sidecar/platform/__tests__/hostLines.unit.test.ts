import { afterEach, describe, expect, it } from 'bun:test';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RETRY_LIMIT,
  reportStartupFailed,
  reportStoreMigrating,
  STARTUP_ERROR,
  STARTUP_ERROR_MESSAGE,
  serverReadyLine,
  startupFailedLine,
  writeHostLine
} from '@sidecar/platform/hostLines';
import { StoreStartupError } from '@sidecar/platform/storage/storeErrors';

/**
 * The lines the sidecar writes for the Tauri host. The host acts on a line only when it is one JSON
 * object on one line, so each case reads back what reached the descriptor.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs `write` against a temporary file's descriptor and returns the file's text. */
function captured(write: (fd: number) => void): string {
  const dir = mkdtempSync(join(tmpdir(), 'host-lines-'));
  dirs.push(dir);
  const path = join(dir, 'stdout');
  const fd = openSync(path, 'w');
  try {
    write(fd);
  } finally {
    closeSync(fd);
  }
  return readFileSync(path, 'utf8');
}

const errno = (code: string) => Object.assign(new Error(code), { code });

describe('writeHostLine', () => {
  it('writes one JSON object and one newline', () => {
    const text = captured((fd) => writeHostLine({ type: 'STORE_MIGRATING', phase: 'copy' }, fd));
    expect(text).toBe('{"type":"STORE_MIGRATING","phase":"copy"}\n');
  });

  it('goes on with the rest of the line after a write that takes part of it', () => {
    const chunks: string[] = [];
    writeHostLine({ type: 'X', value: 'abcdef' }, 1, (_fd, buffer) => {
      const taken = Math.min(5, buffer.length);
      chunks.push(Buffer.from(buffer.subarray(0, taken)).toString('utf8'));
      return taken;
    });
    expect(chunks.join('')).toBe('{"type":"X","value":"abcdef"}\n');
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('tries again after EAGAIN, a pipe the host has not drained', () => {
    let calls = 0;
    const written: string[] = [];
    writeHostLine({ type: 'X' }, 1, (_fd, buffer) => {
      calls += 1;
      if (calls <= 3) throw errno('EAGAIN');
      written.push(Buffer.from(buffer).toString('utf8'));
      return buffer.length;
    });
    expect(calls).toBe(4);
    expect(written).toEqual(['{"type":"X"}\n']);
  });

  it('throws another error at once, and EAGAIN after the retry limit', () => {
    let calls = 0;
    expect(() =>
      writeHostLine({ type: 'X' }, 1, () => {
        calls += 1;
        throw errno('EPIPE');
      })
    ).toThrow('EPIPE');
    expect(calls).toBe(1);

    calls = 0;
    expect(() =>
      writeHostLine({ type: 'X' }, 1, () => {
        calls += 1;
        throw errno('EAGAIN');
      })
    ).toThrow('EAGAIN');
    expect(calls).toBe(RETRY_LIMIT + 1);
  });

  it('counts a write that takes nothing as a retry, so it cannot loop for ever', () => {
    let calls = 0;
    expect(() =>
      writeHostLine({ type: 'X' }, 1, () => {
        calls += 1;
        return 0;
      })
    ).toThrow('could not be written');
    expect(calls).toBe(RETRY_LIMIT + 1);
  });
});

describe('the STORE_MIGRATING line', () => {
  it('carries the phase, the stage and the backup', () => {
    const text = captured((fd) =>
      reportStoreMigrating(
        { phase: 'stage', stage: 'm01-connections-identity', backupFile: 'monghoul.db' },
        fd
      )
    );
    expect(JSON.parse(text)).toEqual({
      type: 'STORE_MIGRATING',
      phase: 'stage',
      stage: 'm01-connections-identity',
      backupFile: 'monghoul.db'
    });
  });

  it('a failed write does not throw, because progress is not a reason to stop startup', () => {
    expect(() =>
      reportStoreMigrating({ phase: 'vacuum', stage: null, backupFile: null }, 987_654)
    ).not.toThrow();
  });
});

describe('the STARTUP_FAILED line', () => {
  it('a store stop carries its code, message, backup, version and the data folder', () => {
    const stop = new StoreStartupError(
      'STORE_UNKNOWN_STAGE',
      'The store holds migration stage m99-next, which this version does not know.',
      'backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db',
      '2.9.0',
      new Error('the cause, with mongodb://user:secret@host')
    );

    const text = captured((fd) => reportStartupFailed(stop, '/data/monghoul', fd));

    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      type: 'STARTUP_FAILED',
      code: 'STORE_UNKNOWN_STAGE',
      message: 'The store holds migration stage m99-next, which this version does not know.',
      backupFile: 'backups/monghoul-v2.20270101T000000000Z.from-2.8.0.db',
      appVersion: '2.9.0',
      dataDir: '/data/monghoul'
    });
    // The cause goes to the log only.
    expect(text).not.toContain('secret');
  });

  it('any other error carries the fixed message and none of its own text', () => {
    const error = new Error('connect ECONNREFUSED mongodb://admin:hunter2@db.internal:27017');
    const line = startupFailedLine(error, null);

    expect(line).toEqual({
      type: 'STARTUP_FAILED',
      code: STARTUP_ERROR,
      message: STARTUP_ERROR_MESSAGE,
      backupFile: null,
      appVersion: null,
      dataDir: null
    });
    expect(JSON.stringify(line)).not.toContain('hunter2');
    expect(startupFailedLine('a thrown string', '/data')).toMatchObject({
      code: STARTUP_ERROR,
      message: STARTUP_ERROR_MESSAGE,
      dataDir: '/data'
    });
  });

  it('a failed write does not throw, so the exit still happens', () => {
    expect(() => reportStartupFailed(new Error('x'), null, 987_654)).not.toThrow();
  });
});

describe('serverReadyLine', () => {
  it('carries the port, the token and the host secret', () => {
    expect(JSON.parse(serverReadyLine(4321, 'trpc-token', 'host-secret'))).toEqual({
      type: 'SERVER_READY',
      port: 4321,
      token: 'trpc-token',
      hostSecret: 'host-secret'
    });
  });
});
