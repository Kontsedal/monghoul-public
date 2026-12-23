import { GenIcon, type IconType } from 'react-icons';
import { MdStorage } from 'react-icons/md';
import { SiMongodb, SiRedis, SiSqlite } from 'react-icons/si';

/**
 * PostgreSQL's glyph: a database cylinder, drawn for this app. The PostgreSQL policy lets anyone
 * use the words "Postgres" and "PostgreSQL" in true statements, and asks permission for any other
 * use of its marks, the Slonik logo included (https://www.postgresql.org/about/policies/trademarks/).
 * So the app names the engine in words and draws no elephant.
 */
export const PostgresqlGlyph: IconType = GenIcon({
  tag: 'svg',
  attr: { viewBox: '0 0 24 24' },
  child: [
    { tag: 'ellipse', attr: { cx: '12', cy: '5.5', rx: '9', ry: '3' }, child: [] },
    { tag: 'path', attr: { d: 'M3 7.1A9 3 0 0 0 21 7.1V12.2A9 3 0 0 1 3 12.2Z' }, child: [] },
    { tag: 'path', attr: { d: 'M3 13.8A9 3 0 0 0 21 13.8V18.6A9 3 0 0 1 3 18.6Z' }, child: [] }
  ]
});

/**
 * ClickHouse's glyph: a cube, the usual picture of an analytical store, drawn for this app. The
 * ClickHouse trademark policy, version 2.0, says "You may use the word mark, but not the logo, to
 * truthfully describe the relationship between your software and ours"
 * (https://clickhouse.com/legal/trademark-policy). So the app names the engine in words and draws
 * none of its bars.
 */
export const ClickhouseGlyph: IconType = GenIcon({
  tag: 'svg',
  attr: { viewBox: '0 0 24 24' },
  child: [
    {
      tag: 'path',
      attr: {
        d: 'M12 2L19.76 6.48L12 10.96L4.24 6.48ZM3.34 8.04L11.1 12.52L11.1 21.48L3.34 17ZM12.9 12.52L20.66 8.04L20.66 17L12.9 21.48Z'
      },
      child: []
    }
  ]
});

/**
 * Each engine's mark, as one glyph in one colour. The connection form's Database type and the
 * tree's connection rows draw it, and any other place that names an engine takes it from here
 * rather than choosing its own.
 *
 * MongoDB, Redis and SQLite show their own logo, from Simple Icons. PostgreSQL and ClickHouse show
 * a glyph of the app's own, because their trademark policies do not let a third-party client show
 * the logo without permission. Each glyph above quotes the line it follows.
 *
 * One colour, because the caller sets the size and the colour: a brand colour would compete with
 * the connection's own colour and with the theme. An engine this table does not name, such as one
 * a later build registers, gets `MdStorage`, the app's database glyph.
 */
export const ENGINE_ICON: Readonly<Record<string, IconType>> = {
  mongodb: SiMongodb,
  postgresql: PostgresqlGlyph,
  clickhouse: ClickhouseGlyph,
  redis: SiRedis,
  sqlite: SiSqlite
};

/** The engine's glyph, or the database glyph for an engine the table does not name. */
export const engineIconOf = (providerId: string): IconType =>
  Object.hasOwn(ENGINE_ICON, providerId) ? (ENGINE_ICON[providerId] as IconType) : MdStorage;
