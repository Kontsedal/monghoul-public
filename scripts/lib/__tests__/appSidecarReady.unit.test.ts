import { describe, expect, it } from 'bun:test';
import { readyFromLine } from '../appSidecar';

/**
 * The handshake parse of the test and video sidecar. A `SERVER_READY` with no `hostSecret` must
 * stop the boot: with an empty secret every grant fails later with a 401.
 */
describe('readyFromLine', () => {
  it('reads the port, the token and the host secret', () => {
    const line = JSON.stringify({ type: 'SERVER_READY', port: 4100, token: 't', hostSecret: 's' });
    expect(readyFromLine(`  ${line}  `)).toEqual({ port: 4100, token: 't', hostSecret: 's' });
  });

  it('skips a line that is not the handshake', () => {
    expect(readyFromLine('{"level":30,"msg":"listening"}')).toBeNull();
    expect(readyFromLine('plain text')).toBeNull();
    expect(readyFromLine('{"type":"SERVER_READY","port":41')).toBeNull();
    expect(readyFromLine(JSON.stringify({ type: 'SERVER_READY', port: 4100 }))).toBeNull();
  });

  it('throws for a handshake with no host secret', () => {
    const line = JSON.stringify({ type: 'SERVER_READY', port: 4100, token: 't' });
    expect(() => readyFromLine(line)).toThrow('sidecar reported SERVER_READY with no hostSecret');
    const empty = JSON.stringify({ type: 'SERVER_READY', port: 4100, token: 't', hostSecret: '' });
    expect(() => readyFromLine(empty)).toThrow('no hostSecret');
  });
});

describe('readyFromLine, by the shell rule', () => {
  it.each([0, 65536, 70000, -1, 4100.5, '4100', null])(
    'skips the handshake with port %p',
    (port) => {
      const line = JSON.stringify({ type: 'SERVER_READY', port, token: 't', hostSecret: 's' });
      expect(readyFromLine(line)).toBeNull();
    }
  );

  it('skips a handshake whose token is empty or not a string', () => {
    for (const token of ['', 7]) {
      const line = JSON.stringify({ type: 'SERVER_READY', port: 4100, token, hostSecret: 's' });
      expect(readyFromLine(line)).toBeNull();
    }
  });

  it('takes the lowest and the highest port', () => {
    for (const port of [1, 65535]) {
      const line = JSON.stringify({ type: 'SERVER_READY', port, token: 't', hostSecret: 's' });
      expect(readyFromLine(line)?.port).toBe(port);
    }
  });
});
