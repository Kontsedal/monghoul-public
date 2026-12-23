/**
 * The review of a Redis console write: what `redisTabs.prepareWriteReview` answers, and the labels of the reasons that
 * make a write destructive. The token lives 60 seconds and reviews one Run of the exact text.
 */

/** Why a Redis write can delete or replace data, so the review asks whatever the profile says. */
export type RedisReviewCode =
  | 'del-many'
  | 'rename-existing'
  | 'mset-existing'
  | 'store-existing'
  | 'set-other-type'
  | 'xtrim'
  | 'ltrim'
  | 'zremrange'
  | 'xgroup-destroy'
  | 'xgroup-delconsumer'
  | 'xgroup-setid'
  | 'xsetid'
  | 'expire-now'
  | 'field-expire-now'
  | 'restore-replace'
  | 'json-root'
  | 'not-checked-existing'
  | 'delete-key'
  | 'import-replace'
  | 'bulk-delete'
  | 'bulk-expire'
  | 'pattern-delete';

/**
 * The words the confirm shows for each reason, after the strip's WRITES: a short noun phrase that
 * starts with the command, as SQL's labels do.
 */
export const REDIS_REVIEW_LABELS: Record<RedisReviewCode, string> = {
  'del-many': 'DEL or UNLINK of more than one key',
  'rename-existing': 'RENAME onto a key that exists',
  'mset-existing': 'MSET over a key that exists',
  // The *STORE commands, BITOP, COPY with REPLACE, and SORT or GEORADIUS with STORE.
  'store-existing': '*STORE, BITOP, COPY, SORT or GEORADIUS result over a key that exists',
  'set-other-type': 'SET, SETEX or PSETEX over a key of another type',
  xtrim: 'XTRIM, which deletes stream entries',
  ltrim: 'LTRIM, which deletes list items',
  zremrange: 'ZREMRANGEBYRANK, BYSCORE or BYLEX, which deletes a range of members',
  'xgroup-destroy': 'XGROUP DESTROY, which deletes a consumer group',
  // A pending entry or a group's place in the stream is gone.
  'xgroup-delconsumer': 'XGROUP DELCONSUMER, which drops the pending entries of a consumer',
  'xgroup-setid': "XGROUP SETID, which moves a consumer group's last ID",
  xsetid: "XSETID, which moves the stream's last ID",
  // A TTL of 0 or less, or a time that has passed, deletes the key at once.
  'expire-now': 'EXPIRE, PEXPIRE, EXPIREAT, PEXPIREAT, GETEX or SET that deletes the key now',
  'field-expire-now':
    'HEXPIRE, HPEXPIRE, HEXPIREAT, HPEXPIREAT, HGETEX or HSETEX that deletes the fields now',
  'restore-replace': 'RESTORE with REPLACE',
  'json-root': 'JSON.DEL, JSON.FORGET or JSON.CLEAR of the whole document',
  'not-checked-existing': 'keys that may exist (not checked)',
  // The key browser's Delete asks always; the console's UNLINK of one key does not.
  'delete-key': 'UNLINK, which deletes the whole key',
  // Import keys in replace mode asks always, with the count of keys it may replace.
  'import-replace': 'Import over keys that exist',
  // The key browser's bulk actions ask always: one click writes many keys.
  'bulk-delete': 'UNLINK of each selected key',
  'bulk-expire': 'EXPIRE of each selected key',
  'pattern-delete': 'UNLINK of each key that matches the pattern'
};

/**
 * What an inspector plan checks before it writes: the values it read (a value plan),
 * that the key still has its type (a key action), or that no key has the name (New key).
 */
export type RedisPlanCheckKind = 'values' | 'key' | 'absent';

export interface RedisWriteReview {
  token: string;
  expiresAt: number;
  /** The exact commands as escaped bytes, one a line; a long value is cut and says so. */
  text: string;
  /** The command's name, or MULTI for a block. */
  command: string;
  /** The commands the text holds, MULTI and EXEC included. */
  commands: number;
  /** The names of the commands, each once, MULTI and EXEC left out. */
  commandNames: string[];
  /** The distinct keys the commands name. */
  keyCount: number;
  reasons: RedisReviewCode[];
  /** The labels of `reasons`, in their order. */
  reasonLabels: string[];
  /** The profile's write protection asks too. */
  writeProtected: boolean;
  /**
   * An inspector plan: what Monghoul checks before it writes,
   * and the confirm says so.
   */
  checked?: RedisPlanCheckKind;
  connectionName: string;
  database: string;
  /**
   * An inspector Apply whose reply was lost: whether the route refused that call for want of a
   * review, before anything ran. Absent when the review did not name a call.
   */
  firstCallRefused?: boolean;
}
