/**
 * The ClickHouse harness: the app's ClickHouse adapters in a packaged binary. `build-server.ts`
 * compiles this entry with the sidecar's flags for the four packaged targets, and CI runs the
 * binary from a folder with no `node_modules` and no source, so a pass proves the driver cycle of
 * the shipped build and not of the checkout. `knip.jsonc` names it as an entry.
 *
 * It prints one JSON header line, then one line per check (`PASS [group] name`, `FAIL [group] name
 * :: detail`, or `INFO ...`), and exits 1 when a check fails. It prints no connection URL and no
 * credential. The checks and their environment are in `checks.ts`.
 */
import { clickhouseChecks } from './checks';

let failures = 0;

function report(group: string, name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failures++;
  const suffix = detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} [${group}] ${name}${suffix}`);
}

async function check(group: string, name: string, body: () => Promise<unknown>): Promise<void> {
  try {
    const detail = await body();
    report(group, name, true, detail);
  } catch (error) {
    report(group, name, false, error instanceof Error ? error.message : String(error));
  }
}

console.log(
  JSON.stringify({
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
    execPath: process.execPath,
    cwd: process.cwd(),
    tls: Boolean(process.env['HARNESS_CLICKHOUSE_CA'])
  })
);
await clickhouseChecks(check, (line) => console.log(line));
console.log(
  failures === 0 ? 'ClickHouse harness: all checks pass' : `ClickHouse harness: ${failures} failed`
);
process.exit(failures === 0 ? 0 : 1);
