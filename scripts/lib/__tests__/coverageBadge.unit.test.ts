import { describe, expect, it } from 'bun:test';
import { appLines, badgeOf, sumLines } from '../coverageBadge';
import { type LcovReport, parseLcov } from '../serverCoverage';

/** A report with one file, whose lines have the given hit counts. */
const file = (path: string, hits: number[]): LcovReport =>
  parseLcov(
    [
      `SF:${path}`,
      ...hits.map((count, i) => `DA:${i + 1},${count}`),
      `LF:${hits.length}`,
      `LH:${hits.filter((count) => count > 0).length}`,
      'end_of_record'
    ].join('\n')
  );

const both = (...reports: LcovReport[]): LcovReport =>
  new Map(reports.flatMap((report) => [...report]));

const SERVER = 'src/sidecar/a.ts';
const SHARED = 'src/shared/b.ts';
const UNLOADED = 'src/shared/c.ts';

describe('the coverage badge', () => {
  it('weighs every folder by its lines, and counts a line that either server suite ran', () => {
    const areas = appLines(
      {
        unit: both(file(SERVER, [1, 0, 0, 0]), file(SHARED, [1, 1])),
        integration: file(SERVER, [0, 1, 1, 0]),
        // The client suite also loads shared code. The server suites own that folder.
        client: both(file('src\\renderer\\d.ts', [1, 1, 1, 1, 0, 0]), file(SHARED, [0, 0]))
      },
      [SERVER, SHARED],
      () => ''
    );
    expect(Object.fromEntries(areas)).toEqual({
      'src/renderer/': { hit: 4, found: 6 },
      'src/sidecar/': { hit: 3, found: 4 },
      'src/shared/': { hit: 2, found: 2 }
    });
    expect(sumLines(areas.values())).toEqual({ hit: 9, found: 12 });
  });

  it('counts a server file that no test loads as uncovered', () => {
    const areas = appLines(
      {
        unit: both(file(SERVER, [1]), file(SHARED, [1])),
        integration: new Map(),
        client: file('src/renderer/d.ts', [1])
      },
      [SERVER, SHARED, UNLOADED],
      () => 'export const c = 1;\nexport const d = 2;\n'
    );
    expect(areas.get('src/shared/')).toEqual({ hit: 1, found: 3 });
  });

  it('refuses reports that miss a folder, so a broken run cannot change the badge', () => {
    const server = both(file(SERVER, [1]), file(SHARED, [1]));
    expect(() =>
      appLines({ unit: server, integration: server, client: server }, [SERVER, SHARED], () => '')
    ).toThrow('src/renderer/');
  });

  it('cuts the percentage, and picks the colour from it', () => {
    expect(badgeOf({ hit: 9499, found: 10000 })).toEqual({
      schemaVersion: 1,
      label: 'line coverage',
      message: '94%',
      color: 'brightgreen'
    });
    expect(badgeOf({ hit: 89, found: 100 }).color).toBe('yellow');
    expect(badgeOf({ hit: 74, found: 100 }).color).toBe('red');
  });
});
