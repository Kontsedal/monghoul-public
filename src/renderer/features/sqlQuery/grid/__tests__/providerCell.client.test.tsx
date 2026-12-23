import {
  SqlCellValue,
  sqlCellRuns,
  sqlCellTitle,
  sqlTypeColor
} from '@renderer/features/sqlQuery/grid/providerCell';
import { setCurrentDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import {
  clickhouseColumnLook,
  postgresqlColumnLook
} from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { SqlCategory, SqlColumn } from '@shared/providers/sql/sqlResult';
import { act, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * A SQL value's color: the theme's token of the same type, so the theme editor's type colors paint
 * PostgreSQL values too.
 */
const pgLook = (category: SqlCategory, typeOid?: number) =>
  postgresqlColumnLook({ category, typeOid } as SqlColumn);

describe('sqlTypeColor', () => {
  const token = (category: SqlCategory, typeOid?: number) =>
    /--color-mongo-type-([a-zA-Z0-9]+)/.exec(
      sqlTypeColor(category, pgLook(category, typeOid).token)
    )?.[1];

  it("maps each category to the token of the same MongoDB type, and PostgreSQL's own two", () => {
    expect(token('integer', 23)).toBe('int32');
    expect(token('integer', 20)).toBe('long');
    expect(token('decimal', 1700)).toBe('decimal128');
    expect(token('float', 701)).toBe('double');
    expect(token('boolean', 16)).toBe('boolean');
    expect(token('date', 1082)).toBe('date');
    expect(token('time', 1083)).toBe('date');
    expect(token('timestamp', 1184)).toBe('timestamp');
    expect(token('interval', 1186)).toBe('interval');
    expect(token('json', 3802)).toBe('object');
    expect(token('array', 1007)).toBe('array');
    expect(token('binary', 17)).toBe('binary');
    expect(token('text', 25)).toBe('string');
    expect(token('other', 2950)).toBe('uuid');
    expect(token('other', 869)).toBe('other');
    // An OID picks its own token only with its category.
    expect(token('text', 20)).toBe('string');
    expect(token('integer')).toBe('int32');
  });
});

describe("a timestamptz in the app's date display format", () => {
  afterEach(() => setCurrentDateDisplayFormat('iso'));
  const draw = (cell: string, typeOid: number, category: 'timestamp' | 'date' = 'timestamp') =>
    render(
      createElement(SqlCellValue, { cell, search: '', category, look: pgLook(category, typeOid) })
    );

  it('draws an instant as a MongoDB date, and follows a change of the setting', () => {
    setCurrentDateDisplayFormat('iso');
    const { container } = draw('2026-10-01 07:43:00+02', 1184);
    expect(container.textContent).toContain('2026-10-01T05:43:00.000Z');
    act(() => setCurrentDateDisplayFormat('unix'));
    expect(container.textContent).toContain(String(Date.UTC(2026, 9, 1, 5, 43)));
  });

  it('marks a Find match inside the date an instant draws, never in its relative time', () => {
    setCurrentDateDisplayFormat('iso');
    const { container } = render(
      createElement(SqlCellValue, {
        cell: '2026-10-01 07:43:00+02',
        search: '05:43',
        category: 'timestamp',
        look: pgLook('timestamp', 1184)
      })
    );
    const marks = [...container.querySelectorAll('.tv-match-mark')].map((mark) => mark.textContent);
    expect(marks).toEqual(['05:43']);
  });

  it('keeps the text of a date and a timestamp under Unix, which needs a zone, and of a text it cannot read', () => {
    setCurrentDateDisplayFormat('unix');
    draw('2026-10-01 07:43:00', 1114);
    expect(screen.getByText('2026-10-01 07:43:00')).toBeTruthy();
    draw('2026-10-01', 1082, 'date');
    expect(screen.getByText('2026-10-01')).toBeTruthy();
    draw('infinity', 1184);
    expect(screen.getByText('infinity')).toBeTruthy();
  });

  it('draws a date and a timestamp in the ISO and Local formats, as the wall clock', () => {
    setCurrentDateDisplayFormat('iso');
    const { container } = draw('2026-10-01 07:43:00.123456', 1114);
    // The ISO shape of an instant, with every digit the server gave and no zone.
    expect(container.textContent).toBe('2026-10-01T07:43:00.123456');
    act(() => setCurrentDateDisplayFormat('local'));
    // Local keeps the server's fraction after the seconds.
    expect(container.textContent).toBe(
      new Date(Date.UTC(2026, 9, 1, 7, 43))
        .toLocaleString(undefined, { timeZone: 'UTC' })
        .replace(':43:00', ':43:00.123456')
    );
    // Relative needs an instant: the text stays.
    act(() => setCurrentDateDisplayFormat('relative'));
    expect(container.textContent).toBe('2026-10-01 07:43:00.123456');
    act(() => setCurrentDateDisplayFormat('local'));
    const date = draw('2026-10-01', 1082, 'date');
    expect(date.container.textContent).toBe(
      new Date(Date.UTC(2026, 9, 1)).toLocaleDateString(undefined, { timeZone: 'UTC' })
    );
    // A text that is no calendar value keeps the server's text.
    expect(draw('2026-02-31', 1082, 'date').container.textContent).toBe('2026-02-31');
    expect(draw('2026-10-01 24:00:00', 1114).container.textContent).toBe('2026-10-01 24:00:00');
    expect(draw('2000-01-01 BC', 1082, 'date').container.textContent).toBe('2000-01-01 BC');
    // The title keeps the exact text, and Fit Column Width measures what draws.
    expect(sqlCellTitle('2026-10-01 07:43:00')).toBe('2026-10-01 07:43:00');
    act(() => setCurrentDateDisplayFormat('iso'));
    const runs = sqlCellRuns({
      cell: '2026-10-01 07:43:00',
      category: 'timestamp',
      look: pgLook('timestamp', 1114)
    });
    expect(runs.map((run) => run.text)).toEqual(['2026-10-01T07:43:00']);
  });

  it("the title keeps PostgreSQL's exact text; Fit Column Width measures what draws", () => {
    setCurrentDateDisplayFormat('iso');
    expect(sqlCellTitle('2026-10-01 07:43:00+02')).toBe('2026-10-01 07:43:00+02');
    const runs = sqlCellRuns({
      cell: '2026-10-01 07:43:00+02',
      category: 'timestamp',
      look: pgLook('timestamp', 1184)
    });
    expect(runs[0]?.text).toBe('2026-10-01T05:43:00.000Z');
    expect(runs).toHaveLength(2);
  });
});

/**
 * ClickHouse's look by the type text: 64-bit and wider integers and UUID take their own colors, and
 * a DateTime draws as an instant in its column's zone.
 */
describe("ClickHouse's column look", () => {
  afterEach(() => setCurrentDateDisplayFormat('iso'));
  const chLook = (typeName: string, timeZone?: string) =>
    clickhouseColumnLook({ typeName, ...(timeZone ? { timeZone } : {}) } as SqlColumn);

  it('picks the token by the type text', () => {
    expect(chLook('UInt64').token).toBe('long');
    expect(chLook('Nullable(Int256)').token).toBe('long');
    expect(chLook('Int32').token).toBeNull();
    expect(chLook('LowCardinality(Nullable(UUID))').token).toBe('uuid');
  });

  it("draws a DateTime as an instant in the column's zone, across a daylight-saving change", () => {
    const berlin = chLook("DateTime64(3, 'Europe/Berlin')", 'Europe/Berlin');
    expect(berlin.instant?.('2026-10-24 08:05:00.123')?.toISOString()).toBe(
      '2026-10-24T06:05:00.123Z'
    );
    expect(berlin.instant?.('2026-12-24 08:05:00')?.toISOString()).toBe('2026-12-24T07:05:00.000Z');
    expect(chLook('DateTime', 'UTC').instant?.('2026-10-24 08:05:00')?.toISOString()).toBe(
      '2026-10-24T08:05:00.000Z'
    );
    // The repeated hour of a daylight-saving change has two instants: the text stays.
    expect(berlin.instant?.('2026-10-25 02:30:00')).toBeNull();
    expect(berlin.instant?.('2026-10-25 01:30:00')?.toISOString()).toBe('2026-10-24T23:30:00.000Z');
    expect(berlin.instant?.('2026-10-25 03:30:00')?.toISOString()).toBe('2026-10-25T02:30:00.000Z');
    // A wall clock the change skips reads with the offset before it.
    expect(berlin.instant?.('2026-03-29 02:30:00')?.toISOString()).toBe('2026-03-29T01:30:00.000Z');
    // Zones far east of UTC: Auckland's repeated hour, and UTC+14.
    const auckland = chLook('DateTime', 'Pacific/Auckland');
    expect(auckland.instant?.('2026-04-05 02:30:00')).toBeNull();
    expect(auckland.instant?.('2026-04-05 01:30:00')?.toISOString()).toBe(
      '2026-04-04T12:30:00.000Z'
    );
    expect(auckland.instant?.('2026-04-05 03:30:00')?.toISOString()).toBe(
      '2026-04-04T15:30:00.000Z'
    );
    const kiritimati = chLook('DateTime', 'Pacific/Kiritimati');
    expect(kiritimati.instant?.('2026-01-01 00:00:00')?.toISOString()).toBe(
      '2025-12-31T10:00:00.000Z'
    );
    // No zone, a zone the runtime does not know, or a text it cannot read: the text stays.
    expect(chLook('DateTime').instant).toBeNull();
    expect(chLook('DateTime', 'Not/AZone').instant?.('2026-10-24 08:05:00')).toBeNull();
    expect(chLook('DateTime', 'UTC').instant?.('2026-10-24')).toBeNull();
  });

  it('draws the instant in a cell, and the title keeps the exact text', () => {
    setCurrentDateDisplayFormat('iso');
    const { container } = render(
      createElement(SqlCellValue, {
        cell: '2026-10-24 08:05:00',
        search: '',
        category: 'timestamp',
        look: chLook('DateTime', 'Asia/Kolkata')
      })
    );
    expect(container.textContent).toContain('2026-10-24T02:35:00.000Z');
    expect(sqlCellTitle('2026-10-24 08:05:00')).toBe('2026-10-24 08:05:00');
  });

  it("keeps the server's text of the repeated hour, under ISO and Local, in the cell and its measure", () => {
    const berlin = chLook('DateTime', 'Europe/Berlin');
    const cell = '2026-10-25 02:30:00';
    for (const format of ['iso', 'local'] as const) {
      setCurrentDateDisplayFormat(format);
      const { container, unmount } = render(
        createElement(SqlCellValue, { cell, search: '', category: 'timestamp', look: berlin })
      );
      expect(container.textContent).toBe(cell);
      expect(sqlCellRuns({ cell, category: 'timestamp', look: berlin })[0]?.text).toBe(cell);
      unmount();
    }
  });
});

describe('cell tokens and measured width', () => {
  it('takes an empty token as a token, and no token as the category', () => {
    expect(sqlTypeColor('integer', '')).not.toBe(sqlTypeColor('integer'));
    expect(sqlTypeColor('integer', null)).toBe(sqlTypeColor('integer'));
    expect(sqlTypeColor('integer', 'long')).not.toBe(sqlTypeColor('integer'));
  });

  it('measures a text cell with a column look that has no instant', () => {
    const plain = { token: null, instant: null };
    expect(sqlCellRuns({ cell: '2026-10-01 07:43:00', category: 'text', look: plain })).toEqual([
      { text: '2026-10-01 07:43:00', face: 'cell' }
    ]);
    expect(sqlCellRuns({ cell: '2026-10-01 07:43:00', category: 'text' })).toEqual([
      { text: '2026-10-01 07:43:00', face: 'cell' }
    ]);
  });

  it('measures a cut value with the cut badge, also in a column that holds instants', () => {
    const cut = { kind: 'truncated' as const, prefix: '2026-10-01 07', originalBytes: 99 };
    const runs = sqlCellRuns({
      cell: cut,
      category: 'timestamp',
      look: pgLook('timestamp', 1184)
    });
    expect(runs.at(-1)).toEqual({ text: 'cut', face: 'xs', gapEm: 0.5 });
  });
});

describe('a cell of bytes that are not UTF-8', () => {
  const bytes = { kind: 'bytes' as const, hex: 'ff41', originalBytes: 2 };

  it('draws its hex with a bytes badge, apart from the text \\xff41', () => {
    render(createElement(SqlCellValue, { cell: bytes, search: '', category: 'text' }));
    expect(screen.getByText('\\xff41')).toBeTruthy();
    expect(document.querySelector('[data-bytes="true"]')?.textContent).toBe('bytes');
    expect(document.querySelector('[data-truncated="true"]')).toBeNull();
  });

  it('says what it is in its title, and measures the badge', () => {
    expect(sqlCellTitle(bytes)).toBe(
      'Bytes that are not UTF-8 text, shown as hex: 2 bytes.\n\\xff41'
    );
    expect(sqlCellTitle('\\xff41')).toBe('\\xff41');
    expect(sqlCellRuns({ cell: bytes, category: 'text' })).toEqual([
      { text: '\\xff41', face: 'mono' },
      { text: 'bytes', face: 'xs', gapEm: 0.5 }
    ]);
    // A cut one says where it was cut, and has both badges.
    const cut = { kind: 'bytes' as const, hex: 'ff', originalBytes: 9 };
    expect(sqlCellTitle(cut)).toBe(
      'Bytes that are not UTF-8 text, shown as hex: 9 bytes. Cut at 1 byte. Open the value to see the whole start.'
    );
    expect(sqlCellRuns({ cell: cut, category: 'text' }).map((run) => run.text)).toEqual([
      '\\xff',
      'bytes',
      'cut'
    ]);
  });
});

describe("a look's own title and its row", () => {
  it("gives the look's title first, with the cell's row, and the shared title when it has none", () => {
    const seen: (number | undefined)[] = [];
    const look = {
      token: null,
      instant: null,
      title: (cell: unknown, rowIndex?: number) => {
        seen.push(rowIndex);
        return cell === null ? 'Not SQL' : undefined;
      },
      display: (_cell: unknown, rowIndex?: number) =>
        rowIndex === 3 ? { text: 'row three', binary: false } : null
    };
    expect(sqlCellTitle(null, undefined, look, 3)).toBe('Not SQL');
    expect(sqlCellTitle('text', undefined, look, 4)).toBe('text');
    expect(sqlCellTitle(null)).toBe('SQL NULL');
    expect(seen).toEqual([3, 4]);
    render(
      createElement(SqlCellValue, { cell: 'x', search: '', category: 'text', look, rowIndex: 3 })
    );
    expect(screen.getByText('row three')).toBeTruthy();
    expect(
      sqlCellRuns({ cell: 'x', category: 'text', look, rowIndex: 3 }).map((run) => run.text)
    ).toEqual(['row three']);
  });
});
