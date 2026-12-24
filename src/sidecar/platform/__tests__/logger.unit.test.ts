import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterPendingWrite,
  createChildLogger,
  flushLogger,
  LOG_SERIALIZERS,
  logger,
  serializeError
} from '@sidecar/platform/logger';
import pino from 'pino';

describe('the error key', () => {
  it('writes the message, the stack and the cause of an Error, and leaves other values alone', () => {
    const lines: string[] = [];
    const log = pino(
      { serializers: LOG_SERIALIZERS },
      { write: (line: string) => void lines.push(line) }
    );
    log.error({ error: new Error('boom', { cause: new Error('root') }) }, 'failed');
    log.error({ error: serializeError(new Error('ready')) }, 'failed');
    log.error({ error: 'text' }, 'failed');
    const [first, second, third] = lines.map((line) => JSON.parse(line).error);
    expect(first.message).toBe('boom');
    expect(first.stack).toContain('boom');
    expect(first.cause.message).toBe('root');
    expect(second.message).toBe('ready');
    expect(third).toBe('text');
  });
});

describe('serializeError', () => {
  it('serializes a basic Error', () => {
    const err = new Error('something broke');
    const result = serializeError(err);
    expect(result['name']).toBe('Error');
    expect(result['message']).toBe('something broke');
    expect(result['stack']).toBeDefined();
    expect(result['cause']).toBeUndefined();
  });

  it('serializes a TypeError', () => {
    const err = new TypeError('not a function');
    const result = serializeError(err);
    expect(result['name']).toBe('TypeError');
    expect(result['message']).toBe('not a function');
  });

  it('serializes an Error with a cause', () => {
    const cause = new Error('root cause');
    const err = new Error('wrapper', { cause });
    const result = serializeError(err);
    expect(result['cause']).toBeDefined();
    const causeObj = result['cause'] as Record<string, unknown>;
    expect(causeObj['name']).toBe('Error');
    expect(causeObj['message']).toBe('root cause');
  });

  it('handles deeply nested cause chain', () => {
    const root = new Error('root');
    const mid = new Error('middle', { cause: root });
    const outer = new Error('outer', { cause: mid });
    const result = serializeError(outer);
    expect(result['message']).toBe('outer');
    const midResult = result['cause'] as Record<string, unknown>;
    expect(midResult['message']).toBe('middle');
    const rootResult = midResult['cause'] as Record<string, unknown>;
    expect(rootResult['message']).toBe('root');
  });

  it('serializes a string error', () => {
    const result = serializeError('string error');
    expect(result['error']).toBe('string error');
  });

  it('serializes a number error', () => {
    const result = serializeError(42);
    expect(result['error']).toBe('42');
  });

  it('serializes null', () => {
    const result = serializeError(null);
    expect(result['error']).toBe('null');
  });

  it('serializes undefined', () => {
    const result = serializeError(undefined);
    expect(result['error']).toBe('undefined');
  });

  it('serializes an object (non-Error)', () => {
    const result = serializeError({ code: 'ENOENT' });
    expect(result['error']).toBe('[object Object]');
  });

  it('includes stack trace in serialized error', () => {
    const err = new Error('traced');
    const result = serializeError(err);
    expect(typeof result['stack']).toBe('string');
    expect(result['stack'] as string).toContain('traced');
  });

  it('handles Error with non-Error cause', () => {
    const err = new Error('with string cause', { cause: 'some string' });
    const result = serializeError(err);
    const causeObj = result['cause'] as Record<string, unknown>;
    expect(causeObj['error']).toBe('some string');
  });
});

describe('logger', () => {
  it('is a pino logger instance', () => {
    expect(logger).toBeDefined();
    expect(typeof logger.info).toBe('function');
    expect(typeof logger.error).toBe('function');
    expect(typeof logger.warn).toBe('function');
    expect(typeof logger.debug).toBe('function');
  });

  it('has a level property', () => {
    expect(typeof logger.level).toBe('string');
  });

  it('does not throw when logging at info level', () => {
    expect(() => logger.info('test log message from unit test')).not.toThrow();
  });

  it('does not throw when logging an object', () => {
    expect(() => logger.info({ key: 'value' }, 'structured log from unit test')).not.toThrow();
  });

  it('does not throw when logging at error level', () => {
    expect(() =>
      logger.error({ err: new Error('test') }, 'error log from unit test')
    ).not.toThrow();
  });
});

describe('createChildLogger', () => {
  it('returns a pino child logger with the provided context', () => {
    const child = createChildLogger({ service: 'test-service' });
    expect(child).toBeDefined();
    expect(typeof child.info).toBe('function');
  });

  it('child logger does not throw when logging', () => {
    const child = createChildLogger({ module: 'auth', requestId: 'abc-123' });
    expect(() => child.info('child log from unit test')).not.toThrow();
  });

  it('returns a different object from the root logger', () => {
    const child = createChildLogger({ component: 'db' });
    expect(child).not.toBe(logger);
  });

  it('accepts an empty context object', () => {
    const child = createChildLogger({});
    expect(child).toBeDefined();
    expect(typeof child.info).toBe('function');
  });

  it('accepts multiple context fields', () => {
    const child = createChildLogger({
      service: 'connection',
      connectionId: 'conn-001',
      userId: 'user-42'
    });
    expect(() => child.warn('multi-context child log from unit test')).not.toThrow();
  });
});

describe('flushLogger', () => {
  it('does not throw when called', () => {
    // In dev mode (NODE_ENV=development or test environment) there is no SonicBoom destination, so
    // flushLogger is a no-op, but it must not throw.
    expect(() => flushLogger()).not.toThrow();
  });

  it('can be called multiple times without error', () => {
    expect(() => {
      flushLogger();
      flushLogger();
      flushLogger();
    }).not.toThrow();
  });
});

describe('afterPendingWrite', () => {
  /** A SonicBoom stand-in: its `_writing` flag and its `drain` event. */
  const sonic = (writing: boolean) => Object.assign(new EventEmitter(), { _writing: writing });

  it('runs at once when no write is in flight, or for a destination with no flag', () => {
    let runs = 0;
    afterPendingWrite(sonic(false), () => runs++);
    afterPendingWrite(null, () => runs++);
    afterPendingWrite({}, () => runs++);
    expect(runs).toBe(3);
  });

  it('waits for the drain of a write in flight, and runs once', async () => {
    const dest = sonic(true);
    let runs = 0;
    afterPendingWrite(dest, () => runs++, 5_000);
    await Bun.sleep(20);
    expect(runs).toBe(0);
    dest.emit('drain');
    dest.emit('drain');
    expect(runs).toBe(1);
  });

  it('ends the wait after the timeout when no drain comes', async () => {
    let runs = 0;
    afterPendingWrite(sonic(true), () => runs++, 10);
    await Bun.sleep(40);
    expect(runs).toBe(1);
  });

  it('a real SonicBoom destination is mid-write after a log call, and flushSync leaves that line', async () => {
    // The fault itself: the line is in flight, so `flushSync` writes nothing of it. Only the
    // drain shows that it landed.
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-pending-write-'));
    const file = join(dir, 'app.log');
    const dest = pino.destination({ fd: openSync(file, 'a'), sync: false });
    try {
      pino({}, dest).error('the line in flight');
      expect((dest as unknown as { _writing: boolean })._writing).toBe(true);
      dest.flushSync();
      expect((dest as unknown as { _writing: boolean })._writing).toBe(true);
      await new Promise<void>((done) => afterPendingWrite(dest, done, 5_000));
      expect(readFileSync(file, 'utf8')).toContain('the line in flight');
    } finally {
      // The file is removed after its fd closes: Windows refuses to delete an open file.
      const closed = new Promise<void>((done) => dest.once('close', () => done()));
      dest.end();
      await closed;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
