import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { groupNotes } from '@renderer/features/redis/values/redisStreamValue';
import { describe, expect, it } from 'vitest';

/** Why a stream's groups or consumers are missing or short, in words. */

const stateOf = (extra: Record<string, unknown>) =>
  ({
    base64: 'a',
    phase: 'done',
    goTo: false,
    answer: 'ok',
    value: { shape: 'table', table: {}, extra }
  }) as unknown as RedisInspectorState;

describe('groupNotes', () => {
  it('names each refusal and the cut', () => {
    expect(groupNotes(stateOf({ groupsState: 'read', consumersState: 'read' }))).toEqual([]);
    expect(groupNotes(stateOf({ groupsState: 'denied' }))).toEqual([
      'No permission to read the consumer groups.'
    ]);
    expect(groupNotes(stateOf({ groupsState: 'unavailable' }))).toEqual([
      'The server did not answer the group list.'
    ]);
    expect(groupNotes(stateOf({ groupsState: 'read', consumersState: 'denied' }))).toEqual([
      'No permission to read the consumers.'
    ]);
    expect(groupNotes(stateOf({ groupsState: 'read', groupsCut: true }))).toEqual([
      'Showing the first 100 groups and 100 consumers of each.'
    ]);
  });
});
