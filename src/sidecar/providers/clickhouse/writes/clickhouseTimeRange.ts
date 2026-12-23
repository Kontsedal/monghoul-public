/**
 * The range a ClickHouse DateTime or DateTime64 keeps. The server reads a time text in the column's zone, or in the session's zone for a type
 * with none, and it clamps a time outside its range with no error: a DateTime before 1970 is
 * stored as 1970-01-01 00:00:00 UTC. So the check reads the text in that zone and compares the
 * moment. 26.3 also clamps a DateTime64 whose local day is after 2299-12-31, so a DateTime64 keeps
 * its local day in range too. A local time that a clock change skips is refused: the server moves
 * it by the gap. Pure.
 */

/** DateTime: seconds from 1970-01-01 00:00:00 UTC, in 32 bits with no sign. */
const DATE_TIME_LAST_MS = 4_294_967_295 * 1000;

/** DateTime64: 1900-01-01 00:00:00 to 2299-12-31 23:59:59 UTC; 26.3 clamps outside it. */
const DATE_TIME64_FIRST_MS = Date.UTC(1900, 0, 1);
const DATE_TIME64_LAST_MS = Date.UTC(2299, 11, 31, 23, 59, 59, 999);
/**
 * DateTime64(9) counts nanoseconds in an Int64, so it ends at 2262-04-11 23:47:16.854775807 UTC;
 * the server refuses a later time (407). The check keeps whole seconds before it.
 */
const DATE_TIME64_9_LAST_MS = Date.UTC(2262, 3, 11, 23, 47, 15, 999);

const formats = new Map<string, Intl.DateTimeFormat | null>();

/** The formatter of a zone, or null when the runtime does not know the zone. */
function formatOf(zone: string): Intl.DateTimeFormat | null {
  let format = formats.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric'
      });
    } catch {
      format = null;
    }
    formats.set(zone, format);
  }
  return format;
}

/** The wall time of the moment `ms` (whole seconds) in a zone, as milliseconds in UTC. */
function wallOf(format: Intl.DateTimeFormat, ms: number): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of format.formatToParts(ms)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const wall = new Date(0);
  wall.setUTCFullYear(parts.year ?? 1970, (parts.month ?? 1) - 1, parts.day ?? 1);
  wall.setUTCHours(parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0, 0);
  return wall.getTime();
}

/**
 * The moment of a wall time in a zone, in milliseconds, or null when a clock change skips that
 * wall time. `wall` holds the wall time as milliseconds in UTC. Undefined when the zone is not
 * known.
 */
function momentOf(wall: number, zone: string): number | null | undefined {
  const format = formatOf(zone);
  if (format === null) return undefined;
  let moment = wall - (wallOf(format, wall) - wall);
  moment = wall - (wallOf(format, moment) - moment);
  return wallOf(format, moment) === wall ? moment : null;
}

/**
 * Whether a wall time happens twice in a zone: the hour a clock change repeats. Its text then names
 * two instants, so a key of that text can match another row. False
 * for a zone the runtime does not know.
 */
export function repeatedLocalTime(wall: number, zone: string): boolean {
  const format = formatOf(zone);
  if (format === null) return false;
  const day = 86_400_000;
  const before = wall - (wallOf(format, wall - day) - (wall - day));
  const after = wall - (wallOf(format, wall + day) - (wall + day));
  return before !== after && wallOf(format, before) === wall && wallOf(format, after) === wall;
}

/** The wall time of a `YYYY-MM-DD hh:mm:ss[.f]` text in whole seconds, as milliseconds in UTC. */
export function wallOfText(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(text);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number) as number[];
  return Date.UTC(y as number, (mo as number) - 1, d, h, mi, s);
}

/** The zone of a type text: `DateTime('Europe/Berlin')` or `DateTime64(3, 'UTC')`, or null. */
export function zoneOfType(type: string): string | null {
  return /'((?:[^'\\]|\\.)*)'\s*\)$/.exec(type)?.[1] ?? null;
}

/**
 * Why a time text is outside its type's range in `zone`, or null. `wall` is the text's wall time
 * in whole seconds, as milliseconds in UTC. A zone the runtime does not know keeps the times that
 * are in range in every zone (14 hours from each end).
 */
export function timeRangeRefusal(
  name: string,
  wall: number,
  zone: string,
  /** A DateTime64's precision, or null for a DateTime. */
  precision: number | null
): string | null {
  const wide = precision !== null;
  const first = wide ? DATE_TIME64_FIRST_MS : 0;
  const last =
    precision === null
      ? DATE_TIME_LAST_MS
      : precision >= 9
        ? DATE_TIME64_9_LAST_MS
        : DATE_TIME64_LAST_MS;
  const range =
    precision === null
      ? 'from 1970-01-01 00:00:00 to 2106-02-07 06:28:15 UTC'
      : precision >= 9
        ? 'from 1900-01-01 00:00:00 to 2262-04-11 23:47:15 UTC'
        : 'from 1900-01-01 00:00:00 to 2299-12-31 23:59:59 UTC';
  const moment = momentOf(wall, zone);
  if (moment === null) {
    return `${name} has a time that the clock change skips in ${zone}.`;
  }
  const margin = moment === undefined ? 14 * 3_600_000 : 0;
  const at = moment ?? wall;
  const inRange = at >= first + margin && at <= last - margin;
  if (inRange && (!wide || (wall >= first && wall <= last))) return null;
  return zone === 'UTC'
    ? `${name} needs a time ${range}.`
    : `${name} needs a time ${range}. The server reads it in ${zone}.`;
}
