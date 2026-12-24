/**
 * The line coverage of the whole app, for the README's badge.
 *
 * It is one weighted number: the lines a test ran, over the lines of `src/renderer/`,
 * `src/sidecar/` and `src/shared/`. The client suite owns the first folder, and the unit and
 * integration suites together own the other two. A file that no test loads counts as 0%.
 */
import {
  checkFloors,
  countsOf,
  type LcovReport,
  mergeReports,
  SOURCE_PREFIXES
} from './serverCoverage';

const CLIENT_PREFIX = 'src/renderer/';

export interface LineCount {
  hit: number;
  found: number;
}

export interface AppReports {
  unit: LcovReport;
  integration: LcovReport;
  client: LcovReport;
}

/** The lines per source folder. A folder with no line stops the run, because its report is wrong. */
export function appLines(
  reports: AppReports,
  serverFiles: string[],
  readSource: (path: string) => string
): Map<string, LineCount> {
  const areas = new Map<string, LineCount>();
  const client: LineCount = { hit: 0, found: 0 };
  for (const [path, file] of reports.client) {
    if (!path.startsWith(CLIENT_PREFIX)) continue;
    client.hit += file.linesHit;
    client.found += file.linesFound;
  }
  areas.set(CLIENT_PREFIX, client);

  const { unit, integration } = reports;
  const rows = checkFloors(
    'both',
    mergeReports(unit, integration),
    countsOf(serverFiles, [unit, integration], readSource),
    SOURCE_PREFIXES.map((prefix) => ({ prefix, lines: 0, functions: 0 }))
  );
  for (const row of rows) areas.set(row.prefix, { hit: row.linesHit, found: row.linesFound });

  for (const [prefix, lines] of areas) {
    if (lines.hit === 0) throw new Error(`the reports hold no covered line under ${prefix}`);
  }
  return areas;
}

export const sumLines = (areas: Iterable<LineCount>): LineCount => {
  const total: LineCount = { hit: 0, found: 0 };
  for (const area of areas) {
    total.hit += area.hit;
    total.found += area.found;
  }
  return total;
};

/** The JSON that shields.io's endpoint badge reads. The percentage is cut, never rounded up. */
export function badgeOf({ hit, found }: LineCount) {
  const value = Math.floor((hit * 100) / found);
  const color = value >= 90 ? 'brightgreen' : value >= 75 ? 'yellow' : 'red';
  return { schemaVersion: 1, label: 'line coverage', message: `${value}%`, color };
}
