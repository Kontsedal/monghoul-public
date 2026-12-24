import {
  type ConsoleSaveAnswer,
  createRedisConsoleLane
} from '@renderer/workspace/providers/redis/redisConsoleLane';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Redis console's save lane: the request lane's rules for a console's text and database.
 */

interface Sent {
  tabId: string;
  expectedRequestRevision: number;
  text: string;
  database: string;
}

function setup() {
  const sent: Sent[] = [];
  const answers: Array<ConsoleSaveAnswer | Error | Promise<ConsoleSaveAnswer>> = [];
  const lane = createRedisConsoleLane({
    saveConsole: async (vars) => {
      sent.push(vars);
      const next = answers.shift();
      const answer = next instanceof Promise ? await next : next;
      if (answer instanceof Error) throw answer;
      return answer ?? { status: 'saved', requestRevision: vars.expectedRequestRevision + 1 };
    }
  });
  lane.observe('t1', 3, { text: 'GET a', database: '0' });
  return { lane, sent, answers };
}

describe('the console save lane', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits 250 ms after the last change, sends the latest once, and moves its base', async () => {
    const { lane, sent } = setup();
    lane.submit('t1', { text: 'GET b', database: '0' });
    lane.submit('t1', { text: 'GET bc', database: '0' });
    expect(lane.status('t1').peek()).toBe('saving');
    await vi.advanceTimersByTimeAsync(249);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([
      { tabId: 't1', expectedRequestRevision: 3, text: 'GET bc', database: '0' }
    ]);
    await lane.flush('t1');
    expect([lane.base('t1'), lane.saved('t1'), lane.settled('t1')]).toEqual([
      4,
      { text: 'GET bc', database: '0' },
      true
    ]);
    // The same snapshot again sends nothing.
    lane.submit('t1', { text: 'GET bc', database: '0' });
    expect(lane.settled('t1')).toBe(true);
  });

  it('sends a database change at once, and flush sends a waiting text at once', async () => {
    const { lane, sent } = setup();
    lane.submit('t1', { text: 'GET a', database: '5' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.database)).toEqual(['5']);
    lane.submit('t1', { text: 'GET z', database: '5' });
    await lane.flush('t1');
    expect(sent.map((s) => s.text)).toEqual(['GET a', 'GET z']);
  });

  it('one save at a time: a change during a save waits, and only the latest goes', async () => {
    const { lane, sent, answers } = setup();
    let release: (answer: ConsoleSaveAnswer) => void = () => {};
    answers.push(new Promise((resolve) => (release = resolve)));
    lane.submit('t1', { text: 'GET 1', database: '0' });
    await vi.advanceTimersByTimeAsync(250);
    lane.submit('t1', { text: 'GET 2', database: '0' });
    lane.submit('t1', { text: 'GET 3', database: '0' });
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toHaveLength(1);
    release({ status: 'saved', requestRevision: 4 });
    await lane.flush('t1');
    expect(sent.map((s) => [s.text, s.expectedRequestRevision])).toEqual([
      ['GET 1', 3],
      ['GET 3', 4]
    ]);
  });

  it('a conflict keeps the local text; theirs loads the stored one, mine saves over it', async () => {
    const { lane, sent, answers } = setup();
    answers.push({
      status: 'conflict',
      code: 'REQUEST_CONFLICT',
      requestRevision: 7,
      text: 'GET theirs',
      database: '0'
    });
    lane.submit('t1', { text: 'GET mine', database: '0' });
    await expect(lane.flush('t1')).rejects.toThrow('saved from elsewhere');
    expect(lane.conflict('t1').peek()).toEqual({
      requestRevision: 7,
      text: 'GET theirs',
      database: '0'
    });
    // The lane stops: a change waits with the kept text.
    lane.submit('t1', { text: 'GET mine 2', database: '0' });
    expect(sent).toHaveLength(1);
    expect(lane.resolveConflict('t1', 'mine')).toBeNull();
    // Mine goes at once, with no flush.
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(2);
    await lane.flush('t1');
    expect(sent[1]).toEqual({
      tabId: 't1',
      expectedRequestRevision: 7,
      text: 'GET mine 2',
      database: '0'
    });
    answers.push({
      status: 'conflict',
      code: 'REQUEST_CONFLICT',
      requestRevision: 9,
      text: 'GET other',
      database: '2'
    });
    lane.submit('t1', { text: 'GET x', database: '0' });
    await expect(lane.flush('t1')).rejects.toThrow();
    expect(lane.resolveConflict('t1', 'theirs')).toEqual({ text: 'GET other', database: '2' });
    expect([lane.base('t1'), lane.settled('t1')]).toEqual([9, true]);
  });

  it('a failure keeps the text, and the next flush sends it again', async () => {
    const { lane, sent, answers } = setup();
    answers.push(new Error('the sidecar is restarting'));
    lane.submit('t1', { text: 'GET f', database: '0' });
    await expect(lane.flush('t1')).rejects.toThrow('could not be saved');
    expect(lane.failure('t1').peek()).toBe('the sidecar is restarting');
    await lane.flush('t1');
    expect(sent.map((s) => s.text)).toEqual(['GET f', 'GET f']);
    expect([lane.failure('t1').peek(), lane.base('t1')]).toEqual([null, 4]);
  });

  it('a record moves the base only while the lane holds nothing, and never back', async () => {
    const { lane } = setup();
    expect(lane.accepts('t1', 5)).toBe(true);
    lane.observe('t1', 5, { text: 'GET r', database: '0' });
    expect(lane.base('t1')).toBe(5);
    lane.observe('t1', 4, { text: 'GET old', database: '0' });
    expect([lane.base('t1'), lane.accepts('t1', 4)]).toEqual([5, false]);
    lane.submit('t1', { text: 'GET typed', database: '0' });
    expect(lane.accepts('t1', 6)).toBe(false);
    lane.observe('t1', 6, { text: 'GET elsewhere', database: '0' });
    expect(lane.base('t1')).toBe(5);
    expect(lane.accepts('none', 1)).toBe(true);
  });

  it('flushAll drains every console and never rejects; release forgets a tab', async () => {
    const { lane, sent, answers } = setup();
    lane.observe('t2', 1, { text: '', database: '0' });
    answers.push(new Error('down'));
    lane.submit('t1', { text: 'GET a1', database: '0' });
    lane.submit('t2', { text: 'GET b1', database: '0' });
    await lane.flushAll();
    expect(sent.map((s) => s.tabId).sort()).toEqual(['t1', 't2']);
    lane.release('t2');
    expect(lane.base('t2')).toBeUndefined();
  });
});
