/**
 * The date helper's ClickHouse output on the fixture's servers: each text must read back as the
 * instant or the day the helper picked, also before 1970 and after a `Date`'s or a `DateTime`'s
 * last year, where the server moves a value to the nearest end with no error. Read-only, and no
 * sidecar: the file posts the text to each server's HTTP port.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`). With `MONGHOUL_CH_REQUIRED=1`, as
 * CI sets it, a fixture that is not up fails the file; without it the file skips.
 */
import { renderDateCode } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { describe, expect, it } from 'vitest';

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

/** The server's answer to `SELECT <expression>` as text. */
async function read(port: number, expression: string): Promise<string> {
  const user = CH_FIXTURE_USERS.reader;
  const response = await fetch(`http://${host}:${port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': user.user, 'X-ClickHouse-Key': user.password },
    body: `SELECT ${expression} FORMAT TSV`
  });
  return (await response.text()).trim();
}

/** The instants an epoch or a DateTime64 must keep: before 1970, with milliseconds, after 2106. */
const INSTANTS = [
  '1960-01-01T00:00:00.000Z',
  '1969-12-31T23:59:59.250Z',
  '1970-01-01T00:00:00.000Z',
  '2026-10-25T14:30:00.250Z',
  '2200-01-01T00:00:00.000Z'
];

/** The days a date output must keep: before and after a `Date`'s years, and its two ends. */
const DAYS = ['1960-01-01', '1970-01-01', '2026-10-25', '2149-06-06', '2200-01-01'];

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`the date helper's ClickHouse output on ${server}`, () => {
    const port = CH_SERVERS[server].port;

    it('an epoch and a DateTime64 read back as the picked instant', async () => {
      for (const iso of INSTANTS) {
        for (const format of ['epoch', 'datetime64']) {
          const text = renderDateCode('clickhouse', format, { mode: 'single', iso });
          const answer = await read(port, `toUnixTimestamp64Milli(toDateTime64(${text}, 3))`);
          expect({ text, ms: answer }).toEqual({ text, ms: String(Date.parse(iso)) });
        }
      }
    });

    it('a date reads back as the picked day', async () => {
      for (const day of DAYS) {
        const text = renderDateCode('clickhouse', 'date', {
          mode: 'single',
          iso: `${day}T00:00:00.000Z`,
          day
        });
        expect({ text, day: await read(port, `toString(${text})`) }).toEqual({ text, day });
      }
    });
  });
}
