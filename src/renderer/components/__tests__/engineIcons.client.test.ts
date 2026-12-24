import {
  ClickhouseGlyph,
  ENGINE_ICON,
  engineIconOf,
  PostgresqlGlyph
} from '@renderer/components/engineIcons';
import { MdStorage } from 'react-icons/md';
import { SiClickhouse, SiMongodb, SiPostgresql } from 'react-icons/si';
import { describe, expect, it } from 'vitest';

describe('engineIconOf', () => {
  it('gives each shipped engine its glyph, and an unknown one the database glyph', () => {
    expect(engineIconOf('mongodb')).toBe(SiMongodb);
    expect(engineIconOf('postgresql')).toBe(PostgresqlGlyph);
    expect(engineIconOf('clickhouse')).toBe(ClickhouseGlyph);
    expect(Object.keys(ENGINE_ICON).sort()).toEqual([
      'clickhouse',
      'mongodb',
      'postgresql',
      'redis',
      'sqlite'
    ]);
    expect(engineIconOf('oracle')).toBe(MdStorage);
    // A name on the object's prototype is no engine.
    expect(engineIconOf('toString')).toBe(MdStorage);
  });

  it('draws no logo whose trademark policy forbids it', () => {
    const shown = Object.values(ENGINE_ICON);
    expect(shown).not.toContain(SiClickhouse);
    expect(shown).not.toContain(SiPostgresql);
  });
});
