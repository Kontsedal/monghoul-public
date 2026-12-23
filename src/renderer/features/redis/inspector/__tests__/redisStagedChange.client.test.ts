import {
  type RedisStagedChange,
  stagedKind
} from '@renderer/features/redis/inspector/redisStagedChange';
import { describe, expect, it } from 'vitest';

/** The kind of a staged change: what the draft's list says before the line's words. */
describe('stagedKind', () => {
  const cases: [string, RedisStagedChange, 'add' | 'change' | 'delete'][] = [
    ['hash-set of a new field', { kind: 'hash-set', field: 'f', before: null, after: 'v' }, 'add'],
    [
      'hash-set of a field there',
      { kind: 'hash-set', field: 'f', before: 'a', after: 'b' },
      'change'
    ],
    ['hash-delete', { kind: 'hash-delete', field: 'f', before: 'a' }, 'delete'],
    ['list-set', { kind: 'list-set', index: '0', length: '1', before: 'a', after: 'b' }, 'change'],
    ['set-add', { kind: 'set-add', member: 'm' }, 'add'],
    ['set-remove', { kind: 'set-remove', member: 'm' }, 'delete'],
    [
      'zset-set of a new member',
      { kind: 'zset-set', member: 'm', before: null, after: '1' },
      'add'
    ],
    [
      'zset-set of a member there',
      { kind: 'zset-set', member: 'm', before: '1', after: '2' },
      'change'
    ],
    ['zset-remove', { kind: 'zset-remove', member: 'm', before: '1' }, 'delete'],
    ['stream-add', { kind: 'stream-add', id: '1-0', fields: [['a', 'b']] }, 'add'],
    ['stream-delete', { kind: 'stream-delete', id: '1-0' }, 'delete'],
    ['value-set', { kind: 'value-set', before: 'a', after: 'b' }, 'change']
  ];

  it.each(cases)('%s', (_name, change, kind) => {
    expect(stagedKind(change)).toBe(kind);
  });
});
