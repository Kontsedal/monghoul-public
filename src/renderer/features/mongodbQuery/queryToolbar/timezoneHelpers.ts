import type { ChoiceOption } from '@renderer/platform/viewTypes';

export function toISOInTimezone(date: Date, tz: string): string {
  const effectiveTz = tz === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : tz;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: effectiveTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    // `hour12: false` renders midnight as "24" in Node's Intl (and wins over
    // hourCycle if both are set); use h23 alone to keep hours in 00–23.
    hourCycle: 'h23'
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';

  // ISO 8601 needs four year digits: Intl writes the year 50 as `50`.
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}.000Z`;
}

function getTimezoneOffset(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset'
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value?.replace('GMT', 'UTC') ?? '';
  } catch {
    return '';
  }
}

/** Curated list of commonly used timezones, ordered west→east */
const TIMEZONES: [string, string][] = [
  ['Pacific/Midway', 'Midway Island'],
  ['Pacific/Honolulu', 'Hawaii'],
  ['America/Anchorage', 'Alaska'],
  ['America/Los_Angeles', 'Pacific (US)'],
  ['America/Denver', 'Mountain (US)'],
  ['America/Phoenix', 'Arizona'],
  ['America/Chicago', 'Central (US)'],
  ['America/New_York', 'Eastern (US)'],
  ['America/Caracas', 'Caracas'],
  ['America/Halifax', 'Atlantic (Canada)'],
  ['America/Sao_Paulo', 'São Paulo'],
  ['America/Argentina/Buenos_Aires', 'Buenos Aires'],
  ['Atlantic/Azores', 'Azores'],
  ['Atlantic/Cape_Verde', 'Cape Verde'],
  ['Europe/London', 'London'],
  ['Europe/Lisbon', 'Lisbon'],
  ['Europe/Paris', 'Paris'],
  ['Europe/Berlin', 'Berlin'],
  ['Europe/Amsterdam', 'Amsterdam'],
  ['Europe/Brussels', 'Brussels'],
  ['Europe/Rome', 'Rome'],
  ['Europe/Madrid', 'Madrid'],
  ['Europe/Warsaw', 'Warsaw'],
  ['Europe/Zurich', 'Zurich'],
  ['Europe/Prague', 'Prague'],
  ['Europe/Stockholm', 'Stockholm'],
  ['Europe/Vienna', 'Vienna'],
  ['Africa/Cairo', 'Cairo'],
  ['Africa/Johannesburg', 'Johannesburg'],
  ['Europe/Athens', 'Athens'],
  ['Europe/Bucharest', 'Bucharest'],
  ['Europe/Helsinki', 'Helsinki'],
  ['Europe/Kyiv', 'Kyiv'],
  ['Europe/Istanbul', 'Istanbul'],
  ['Europe/Moscow', 'Moscow'],
  ['Asia/Dubai', 'Dubai'],
  ['Asia/Tbilisi', 'Tbilisi'],
  ['Asia/Karachi', 'Karachi'],
  ['Asia/Kolkata', 'India (IST)'],
  ['Asia/Kathmandu', 'Kathmandu'],
  ['Asia/Dhaka', 'Dhaka'],
  ['Asia/Bangkok', 'Bangkok'],
  ['Asia/Jakarta', 'Jakarta'],
  ['Asia/Ho_Chi_Minh', 'Ho Chi Minh'],
  ['Asia/Singapore', 'Singapore'],
  ['Asia/Hong_Kong', 'Hong Kong'],
  ['Asia/Shanghai', 'Shanghai'],
  ['Asia/Taipei', 'Taipei'],
  ['Asia/Seoul', 'Seoul'],
  ['Asia/Tokyo', 'Tokyo'],
  ['Australia/Adelaide', 'Adelaide'],
  ['Australia/Sydney', 'Sydney'],
  ['Australia/Melbourne', 'Melbourne'],
  ['Australia/Brisbane', 'Brisbane'],
  ['Australia/Perth', 'Perth'],
  ['Pacific/Auckland', 'Auckland'],
  ['Pacific/Fiji', 'Fiji']
];

/** Raw UTC offset entries. Etc/GMT signs are inverted: Etc/GMT+5 = UTC-5 */
const UTC_OFFSETS: [string, string][] = [
  ['Etc/GMT+12', 'UTC-12'],
  ['Etc/GMT+11', 'UTC-11'],
  ['Etc/GMT+10', 'UTC-10'],
  ['Etc/GMT+9', 'UTC-9'],
  ['Etc/GMT+8', 'UTC-8'],
  ['Etc/GMT+7', 'UTC-7'],
  ['Etc/GMT+6', 'UTC-6'],
  ['Etc/GMT+5', 'UTC-5'],
  ['Etc/GMT+4', 'UTC-4'],
  ['Etc/GMT+3', 'UTC-3'],
  ['Etc/GMT+2', 'UTC-2'],
  ['Etc/GMT+1', 'UTC-1'],
  ['Etc/GMT-1', 'UTC+1'],
  ['Etc/GMT-2', 'UTC+2'],
  ['Etc/GMT-3', 'UTC+3'],
  ['Etc/GMT-4', 'UTC+4'],
  ['Etc/GMT-5', 'UTC+5'],
  ['Asia/Kolkata', 'UTC+5:30'],
  ['Etc/GMT-6', 'UTC+6'],
  ['Etc/GMT-7', 'UTC+7'],
  ['Etc/GMT-8', 'UTC+8'],
  ['Etc/GMT-9', 'UTC+9'],
  ['Asia/Kathmandu', 'UTC+5:45'],
  ['Etc/GMT-10', 'UTC+10'],
  ['Etc/GMT-11', 'UTC+11'],
  ['Etc/GMT-12', 'UTC+12'],
  ['Etc/GMT-13', 'UTC+13'],
  ['Etc/GMT-14', 'UTC+14']
];

function buildTimezoneOptions(): ChoiceOption[] {
  return [
    { value: 'UTC', label: 'UTC', description: 'UTC+0' },
    {
      value: 'local',
      label: 'Local Time',
      description: Intl.DateTimeFormat().resolvedOptions().timeZone
    },
    // Raw UTC offsets
    ...UTC_OFFSETS.filter(([, label]) => label !== 'UTC+0').map(([tz, label]) => ({
      value: tz,
      label,
      description: ''
    })),
    // Cities
    ...TIMEZONES.map(([tz, label]) => {
      const offset = getTimezoneOffset(tz);
      return { value: tz, label, description: offset };
    })
  ];
}

let _cached: ChoiceOption[] | null = null;

export function getTimezoneOptions(): ChoiceOption[] {
  if (!_cached) {
    _cached = buildTimezoneOptions();
  }
  return _cached;
}

/** Returns wall-clock "now" parts in the given timezone. */
export function nowInTimezone(tz: string) {
  const effectiveTz = tz === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : tz;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: effectiveTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    // h23 alone (not hour12: false, which renders midnight as "24" in Node's Intl).
    hourCycle: 'h23'
  }).formatToParts(new Date());
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const dayOfWeek: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
  };
  return {
    year: get('year'),
    month: get('month') - 1,
    day: get('day'),
    weekday: dayOfWeek[wd] ?? 0,
    hours: get('hour'),
    minutes: get('minute'),
    seconds: get('second')
  };
}

/**
 * One instant, written out in a zone: `Sat, 12 Sep 2026 00:00:00 UTC+3`.
 *
 * The date helper's output is a UTC ISO string, because that is what MongoDB stores, while the
 * user picked a wall-clock time in whichever zone the dropdown is on. Without this line the two
 * cannot be compared without doing the arithmetic by hand.
 */
export function formatInTimezone(iso: string, tz: string): string {
  const effectiveTz = tz === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : tz;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const body = new Intl.DateTimeFormat('en-GB', {
      timeZone: effectiveTz,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).format(date);
    const offset = getTimezoneOffset(effectiveTz);
    return offset ? `${body} ${offset}` : body;
  } catch {
    return iso;
  }
}

/**
 * How long a range lasts, in the largest unit that gives a whole number: `3 days`, `5 hours`,
 * `90 seconds`. A range of under a second reads `0 seconds`.
 */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (seconds < 60) return plural(seconds, 'second');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.round(hours / 24), 'day');
}
