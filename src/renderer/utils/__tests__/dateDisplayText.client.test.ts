import { afterEach, describe, expect, it, vi } from 'vitest';

/** A SQL date or zone-free timestamp in the date display format. */

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

/** A fresh copy of the module, so its formatters are not made yet. */
const fresh = () => import('@renderer/utils/dateDisplayText');

describe('formatCalendarText under Local', () => {
  it('makes its two formatters once for a whole grid of cells', async () => {
    const { formatCalendarText, setCurrentDateDisplayFormat } = await fresh();
    setCurrentDateDisplayFormat('local');
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    for (let day = 1; day <= 28; day++) {
      const text = `2026-02-${String(day).padStart(2, '0')}`;
      formatCalendarText(text);
      formatCalendarText(`${text} 07:43:00`);
    }
    expect(made).toHaveBeenCalledTimes(2);
    setCurrentDateDisplayFormat('iso');
  });

  it('writes the same text as toLocaleString and toLocaleDateString in UTC', async () => {
    const { formatCalendarText, setCurrentDateDisplayFormat } = await fresh();
    setCurrentDateDisplayFormat('local');
    expect(formatCalendarText('2026-10-01 07:43:00')).toBe(
      new Date(Date.UTC(2026, 9, 1, 7, 43)).toLocaleString(undefined, { timeZone: 'UTC' })
    );
    expect(formatCalendarText('2026-10-01')).toBe(
      new Date(Date.UTC(2026, 9, 1)).toLocaleDateString(undefined, { timeZone: 'UTC' })
    );
    setCurrentDateDisplayFormat('iso');
  });
});

describe("formatCalendarText keeps the server's fraction under Local", () => {
  it('draws 07:43:00.1 and 07:43:00.9 apart, with the digits after the seconds', async () => {
    const { formatCalendarText, setCurrentDateDisplayFormat } = await fresh();
    setCurrentDateDisplayFormat('local');
    const tenth = formatCalendarText('2026-10-01 07:43:00.1');
    const nine = formatCalendarText('2026-10-01 07:43:00.900123');
    expect(tenth).not.toBe(nine);
    expect(tenth).toContain(':00.1');
    expect(nine).toContain(':00.900123');
    expect(formatCalendarText('2026-10-01 07:43:00')).not.toContain(':00.');
    setCurrentDateDisplayFormat('iso');
  });
});
