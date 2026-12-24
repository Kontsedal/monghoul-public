import { describe, expect, it } from 'bun:test';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import {
  applyAdjustments,
  BLOCK_MARGIN_MS,
  SLOW_READ_TEXT,
  waitsOnServer
} from '@sidecar/providers/redis/run/redisRunAdjust';

/**
 * What a console run changes in what it sends: a COUNT over 5,000 and a block time past the time
 * limit are cut and said, a slow read is said, and a notice holds numbers only.
 */

const commandsOf = (text: string) =>
  tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
const words = (args: readonly Uint8Array[]) =>
  args.map((arg) => Buffer.from(arg).toString('latin1'));

function adjusted(text: string, remainingMs = 30_000) {
  const out = applyAdjustments(commandsOf(text), remainingMs);
  return { ...out, sent: out.commands.map(words) };
}

describe('COUNT', () => {
  it('cuts a COUNT over 5,000 and says so; a smaller one stays', () => {
    const cut = adjusted('SCAN 0 COUNT 100000');
    expect(cut.sent).toEqual([['SCAN', '0', 'COUNT', '5000']]);
    expect(cut.notices).toEqual([{ code: 'count-cut', text: 'COUNT 100000 was cut to 5000.' }]);
    const kept = adjusted('SCAN 0 COUNT 100');
    expect([kept.sent, kept.notices]).toEqual([[['SCAN', '0', 'COUNT', '100']], []]);
  });

  it('cuts the COUNT the server reads: the last, and in HSCAN, SSCAN and ZSCAN', () => {
    expect(adjusted('SCAN 0 MATCH a* COUNT 10 COUNT 100000').sent).toEqual([
      ['SCAN', '0', 'MATCH', 'a*', 'COUNT', '10', 'COUNT', '5000']
    ]);
    for (const command of ['HSCAN', 'SSCAN', 'ZSCAN']) {
      expect(adjusted(`${command} key 0 COUNT 9999`).sent[0]?.at(-1)).toBe('5000');
    }
  });

  it('a very long number is not repeated in a notice; a COUNT past 64 bits is for the server', () => {
    const cut = adjusted(`XREAD BLOCK ${'9'.repeat(40)} STREAMS s $`);
    expect(cut.notices[0]?.text).toBe(
      'The typed wait was cut to 29500 ms, the time left of the command time limit.'
    );
    expect(adjusted(`SCAN 0 COUNT ${'9'.repeat(40)}`).notices).toEqual([]);
  });
});

describe('a block time', () => {
  it('BLOCK 0 becomes the time left less the margin, in ms, and says so', () => {
    const cut = adjusted('XREAD BLOCK 0 STREAMS s $', 30_000);
    expect(cut.sent).toEqual([
      ['XREAD', 'BLOCK', String(30_000 - BLOCK_MARGIN_MS), 'STREAMS', 's', '$']
    ]);
    expect(cut.notices).toEqual([
      {
        code: 'block-cut',
        text: 'A wait with no end was cut to 29500 ms, the time left of the command time limit.'
      }
    ]);
    expect(cut.blocking).toBe(true);
  });

  it('a block under the limit stays with no notice; one over it is cut', () => {
    const kept = adjusted('XREAD BLOCK 5000 STREAMS s $', 30_000);
    expect([kept.sent[0]?.[2], kept.notices, kept.blocking]).toEqual(['5000', [], true]);
    const over = adjusted('XREAD BLOCK 90000 STREAMS s $', 30_000);
    expect(over.sent[0]?.[2]).toBe('29500');
    expect(over.notices[0]?.text).toBe(
      'A wait of 90000 ms was cut to 29500 ms, the time left of the command time limit.'
    );
  });

  it('a pop waits in seconds: 0 is cut, 0.5 stays', () => {
    const cut = adjusted('BLPOP k 0', 10_000);
    expect(cut.sent).toEqual([['BLPOP', 'k', '9.5']]);
    expect(cut.notices[0]?.text).toBe(
      'A wait with no end was cut to 9.5 seconds, the time left of the command time limit.'
    );
    expect(adjusted('BLPOP k 0.5', 10_000).sent).toEqual([['BLPOP', 'k', '0.5']]);
  });

  it('leaves a value that is no number for the server, and a key named BLOCK is no block', () => {
    const bad = adjusted('XREAD BLOCK soon STREAMS s $');
    expect([bad.sent[0]?.[2], bad.notices, bad.blocking]).toEqual(['soon', [], false]);
    const named = adjusted('XREAD STREAMS block 0');
    expect([named.sent, named.notices, named.blocking]).toEqual([
      [['XREAD', 'STREAMS', 'block', '0']],
      [],
      false
    ]);
  });

  it('sends 1 ms when the time left is under the margin', () => {
    expect(adjusted('XREAD BLOCK 0 STREAMS s $', 200).sent[0]?.[2]).toBe('1');
    expect(adjusted('BLPOP k 0', 100).sent[0]?.[2]).toBe('0.001');
  });

  it('waitsOnServer finds a typed block time, and nothing else', () => {
    expect(waitsOnServer(commandsOf('XREAD BLOCK 10 STREAMS s $'))).toBe(true);
    expect(waitsOnServer(commandsOf('XREAD STREAMS s $'))).toBe(false);
    expect(waitsOnServer(commandsOf('GET k'))).toBe(false);
  });
});

describe('a slow read and the notices', () => {
  it('says a slow read once, in a block too, and never names a key or a value', () => {
    const one = adjusted('HGETALL secret-key');
    expect([one.slow, one.notices]).toEqual([true, [{ code: 'slow-read', text: SLOW_READ_TEXT }]]);
    const block = adjusted('MULTI\nHGETALL a\nSMEMBERS b\nEXEC');
    expect(block.notices).toEqual([{ code: 'slow-read', text: SLOW_READ_TEXT }]);
    const scan = adjusted('SSCAN secret-key 0 MATCH secret* COUNT 100000');
    expect(JSON.stringify(scan.notices)).not.toContain('secret');
    expect(adjusted('GET k')).toMatchObject({ slow: false, notices: [], blocking: false });
  });

  it('keeps at most 8 notices, as a stored result holds', () => {
    const scans = Array.from({ length: 10 }, (_, i) => `SCAN ${i} COUNT 100000`).join('\n');
    const block = adjusted(`MULTI\n${scans}\nEXEC`);
    expect(block.notices).toHaveLength(8);
    expect(block.sent.filter((args) => args.at(-1) === '5000')).toHaveLength(10);
  });

  it('keeps the typed commands as they are', () => {
    const typed = commandsOf('SCAN 0 COUNT 100000');
    applyAdjustments(typed, 30_000);
    expect(words(typed[0] ?? [])).toEqual(['SCAN', '0', 'COUNT', '100000']);
  });
});
