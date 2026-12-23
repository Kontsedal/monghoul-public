/**
 * One staged change of the key inspector's draft, and its kind. The types
 * live here, apart from the draft's controller, so the draft's views and its rules read them with
 * no import of the controller.
 */

/** One staged change, with what the inspector showed. Bytes are base64; a score is text. */
export type RedisStagedChange =
  | { kind: 'hash-set'; field: string; before: string | null; after: string }
  | { kind: 'hash-delete'; field: string; before: string }
  | { kind: 'list-set'; index: string; length: string; before: string; after: string }
  | { kind: 'set-add'; member: string }
  | { kind: 'set-remove'; member: string }
  | { kind: 'zset-set'; member: string; before: string | null; after: string }
  | { kind: 'zset-remove'; member: string; before: string }
  | { kind: 'stream-add'; id: string; fields: [string, string][] }
  | { kind: 'stream-delete'; id: string }
  | { kind: 'value-set'; before: string; after: string };

/** What a staged change does to its part: the draft's list says it before the line's words. */
export type RedisStagedKind = 'add' | 'change' | 'delete';

/** The kind of a staged change. A set of a field or a member that was not there adds it. */
export function stagedKind(change: RedisStagedChange): RedisStagedKind {
  switch (change.kind) {
    case 'hash-delete':
    case 'set-remove':
    case 'zset-remove':
    case 'stream-delete':
      return 'delete';
    case 'set-add':
    case 'stream-add':
      return 'add';
    case 'hash-set':
    case 'zset-set':
      return change.before === null ? 'add' : 'change';
    case 'list-set':
    case 'value-set':
      return 'change';
  }
}
