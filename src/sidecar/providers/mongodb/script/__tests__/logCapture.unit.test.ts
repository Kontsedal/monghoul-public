import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import vm from 'node:vm';
import type { QueryLogEntry } from '@shared/types';
import { createLogCapture } from '@sidecar/providers/mongodb/script/sandbox';

/**
 * `createLogCapture` records into the buffer and never writes to the real console. The console
 * is stubbed per test so the last case can assert that.
 */
let consoleSpies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((method) =>
    spyOn(console, method).mockImplementation(() => {})
  );
});

afterEach(() => {
  for (const spy of consoleSpies) spy.mockRestore();
});

describe('createLogCapture', () => {
  it('captures console.log / warn / error into the provided buffer', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    new vm.Script(
      'console.log("hello", 123); console.warn("careful"); console.error("boom")'
    ).runInContext(ctx);
    expect(logs.map((l) => l.level)).toEqual(['log', 'warn', 'error']);
    expect(logs[0]!.message).toBe('hello 123');
    expect(logs[1]!.message).toBe('careful');
    expect(logs[2]!.message).toBe('boom');
  });

  it('captures print / printjson', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    new vm.Script('print("first"); printjson({ a: 1, b: [2, 3] })').runInContext(ctx);
    expect(logs).toHaveLength(2);
    expect(logs[0]!.message).toBe('first');
    expect(JSON.parse(logs[1]!.message)).toEqual({ a: 1, b: [2, 3] });
  });

  it('inspects objects for console.log so nested structures stay readable', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    new vm.Script('console.log({ nested: { x: 1 } })').runInContext(ctx);
    expect(logs[0]!.message).toContain('nested');
    expect(logs[0]!.message).toContain('x: 1');
  });

  it('handles circular references without throwing', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    // node:util inspect handles circular references natively
    expect(() =>
      new vm.Script('const o = {}; o.self = o; console.log(o)').runInContext(ctx)
    ).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]!.message).toContain('Circular');
  });

  it('truncates at MAX_LOGS_PER_EXECUTION with a warn marker', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    new vm.Script('for (let i = 0; i < 600; i++) console.log(i);').runInContext(ctx);
    // MAX_LOGS is 500; plus one truncation marker = 501
    expect(logs).toHaveLength(501);
    expect(logs[500]!.level).toBe('warn');
    expect(logs[500]!.message).toContain('truncated');
  });

  it('assigns monotonic-ish timestamps', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    new vm.Script('console.log("a"); console.log("b"); console.log("c");').runInContext(ctx);
    expect(logs[0]!.ts).toBeLessThanOrEqual(logs[1]!.ts);
    expect(logs[1]!.ts).toBeLessThanOrEqual(logs[2]!.ts);
  });

  /**
   * The shell reads the sidecar's stdout: a `SERVER_READY` line there sets the port, the token
   * and the host secret, and every other line goes to `sidecar.log`. So a script's output must
   * reach the buffer and nothing else.
   */
  it('never writes to the real console, so a script cannot print to the sidecar stdout', () => {
    const logs: QueryLogEntry[] = [];
    const capture = createLogCapture(logs);
    const ctx = vm.createContext(capture);
    const forged = JSON.stringify({ type: 'SERVER_READY', port: 1, token: 't', hostSecret: 's' });

    new vm.Script(
      `console.log(${JSON.stringify(forged)}); console.warn("careful"); console.error("boom");
       console.info("fyi"); console.debug("noisy"); print(${JSON.stringify(forged)});
       printjson({ type: "SERVER_READY", port: 1 })`
    ).runInContext(ctx);

    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    expect(logs.map((l) => l.level)).toEqual([
      'log',
      'warn',
      'error',
      'info',
      'debug',
      'log',
      'log'
    ]);
    expect(logs[0]!.message).toBe(forged);
  });
});
