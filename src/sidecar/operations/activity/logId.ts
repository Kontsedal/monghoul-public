/**
 * The ID of a new log row: the creation time in ms as 9 base-36
 * digits, a sequence of 3 base-36 digits for IDs inside one ms, and 10 random characters. The
 * activity list breaks a `created_at` tie (whole seconds) by the ID, so a burst inside one second
 * reads in the order it began. A legacy row keeps its nanoid.
 */
import { customAlphabet } from 'nanoid';

const TIME_DIGITS = 9;
const SEQUENCE_DIGITS = 3;
const SEQUENCE_LIMIT = 36 ** SEQUENCE_DIGITS;
const random = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 10);

let lastMs = -1;
let sequence = 0;

/**
 * A new log ID for a row created at `nowMs`. The IDs of one process sort in the order they were
 * made: a clock that goes back, or a full sequence, moves the time part forward instead.
 */
export function newLogId(nowMs: number): string {
  if (nowMs > lastMs) {
    lastMs = nowMs;
    sequence = 0;
  } else if (sequence + 1 < SEQUENCE_LIMIT) {
    sequence += 1;
  } else {
    lastMs += 1;
    sequence = 0;
  }
  return (
    lastMs.toString(36).padStart(TIME_DIGITS, '0') +
    sequence.toString(36).padStart(SEQUENCE_DIGITS, '0') +
    random()
  );
}
