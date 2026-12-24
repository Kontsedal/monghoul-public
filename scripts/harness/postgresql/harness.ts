/**
 * The PostgreSQL harness: the app's PostgreSQL adapters and parser in a packaged binary.
 * `build-server.ts` compiles this entry with the sidecar's flags for the four packaged targets,
 * and CI runs the binary from a folder with no `node_modules` and no source, which proves the
 * driver cycle, the loader and the embedded WASM outside the repository. `knip.jsonc` names it as
 * an entry.
 *
 * A compiled binary can still find the stock WASM file when it runs on the machine that built it,
 * so the load check does not trust a passing parse alone: the glue must have taken the WASM from
 * the loader's hook, and in a compiled binary the loader must have read the embedded path
 * (`B:/~BUN/` on Windows, `/$bunfs/` on Linux and macOS).
 *
 * It prints one JSON header line, then one line per check (`PASS [group] name`, `FAIL [group] name
 * :: detail`, or `INFO ...`), and exits 1 when a check fails. It prints no connection URL and no
 * credential.
 */

import { basename } from 'node:path';
import libpgQueryPackage from 'libpg-query/package.json' with { type: 'json' };
import pgPackage from 'pg/package.json' with { type: 'json' };
import pgsqlParserPackage from 'pgsql-parser/package.json' with { type: 'json' };
import {
  embeddedParserLoad,
  embeddedParserWasmPath,
  loadPostgresParser,
  parsePostgresStatements
} from '../../../src/sidecar/providers/postgresql/statements/postgresqlParser';
import { driverChecks } from './driverChecks';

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

function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`);
  }
}

/** The parser loads from the embedded WASM and splits at the real `;`. */
async function parseChecks(): Promise<void> {
  await check('parse', 'the parser loads from the embedded WASM', async () => {
    const started = performance.now();
    const parser = await loadPostgresParser();
    if (!embeddedParserLoad.fromBytes)
      throw new Error('the parser did not start from the embedded bytes');
    const compiled = !/^bun(\.exe)?$/i.test(basename(process.execPath));
    const embedded = /^(B:\/~BUN\/|\/\$bunfs\/)/.test(embeddedParserWasmPath);
    if (compiled && !embedded) throw new Error('a compiled binary read a WASM path outside itself');
    return {
      loadMs: Math.round(performance.now() - started),
      version: parser.parseSync('SELECT 1').version,
      compiled,
      wasmBytes: embeddedParserLoad.wasmBytes
    };
  });
  await check('parse', 'statements split at the real semicolons, in UTF-8 bytes', async () => {
    const sql = `SELECT "a;b", '😀;' /* x /* y ; */ ; */; SELECT $t$ ; $t$;`;
    const outcome = await parsePostgresStatements(sql);
    if (!outcome.ok) throw new Error(outcome.message);
    const ranges = outcome.statements.map((s) => [s.byteStart, s.byteEnd, s.text]);
    expectEqual(
      ranges,
      [
        [0, 41, `SELECT "a;b", '😀;' /* x /* y ; */ ; */`],
        [43, 59, 'SELECT $t$ ; $t$']
      ],
      'ranges'
    );
    return ranges.length;
  });
  await check('parse', 'a syntax error answers its UTF-16 position', async () => {
    const outcome = await parsePostgresStatements('SELECT 😀 SELEC 1');
    expectEqual(
      outcome,
      { ok: false, message: 'syntax error at or near "1"', positionUtf16: 16 },
      'error'
    );
  });
}

console.log(
  JSON.stringify({
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
    execPath: process.execPath,
    cwd: process.cwd(),
    pg: pgPackage.version,
    pgsqlParser: pgsqlParserPackage.version,
    libpgQuery: libpgQueryPackage.version,
    embeddedWasmPath: embeddedParserWasmPath
  })
);
await parseChecks();
await driverChecks(check, (line) => console.log(line));
console.log(
  failures === 0 ? 'PostgreSQL harness: all checks pass' : `PostgreSQL harness: ${failures} failed`
);
process.exit(failures === 0 ? 0 : 1);
