import { describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  dottedName,
  type Node,
  readSources,
  type SourceFile,
  sampleSource
} from '@tests/helpers/sourceCode';

/**
 * The acquisition audit's source checks. No module holds a runtime owner, and only the three
 * owners the runtime builds can build a MongoClient. The checks read the parsed code of every code
 * file under `src/sidecar`, so a comment counts for nothing. The fixtures below hold each way past
 * them.
 */

const SRC = join(REPO_ROOT, 'src/sidecar');
const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function codeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : codeFiles(path);
    return CODE.test(path) ? [path] : [];
  });
}

/**
 * The code can build a MongoClient: `new MongoClient`, `MongoClient.connect`, a value import or a
 * re-export of the class (an alias too), or the whole package by a namespace, default, `require`
 * or dynamic import. A `type` import cannot build one.
 */
function buildsClient(file: SourceFile): boolean {
  if (
    file.calls.some((name) => /^new (.+\.)?MongoClient$|(^|\.)MongoClient\.connect$/.test(name))
  ) {
    return true;
  }
  return file.imports.some(
    (each) =>
      each.specifier === 'mongodb' &&
      each.names.some((name) => name === '*' || name === 'default' || name === 'MongoClient')
  );
}

/** The owners one runtime holds; a module-level holder of one is a process-wide owner again. */
const OWNERS = [
  'ConnectionPool',
  'MongoClientFactory',
  'SSHTunnelService',
  'MonitoringClientPool',
  'ProviderRuntime'
];

/**
 * The module-level variables that hold a runtime owner: typed as one (in a union too), or built
 * as one, at the top of a module.
 */
function ownerHolders(file: SourceFile): string[] {
  const holders: string[] = [];
  for (const statement of file.program.body as Node[]) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? (statement.declaration as Node | null)
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node;
      const typed = id.typeAnnotation ? file.textOf(id.typeAnnotation as Node) : '';
      const init = declarator.init as Node | null;
      const built = init?.type === 'NewExpression' ? file.textOf(init.callee as Node) : '';
      if (OWNERS.some((owner) => new RegExp(`\\b${owner}\\b`).test(typed) || built === owner)) {
        holders.push(id.name as string);
      }
    }
  }
  return holders;
}

/** A write to a property of `globalThis`, cast or not. */
function writesGlobal(file: SourceFile): boolean {
  for (const node of file.nodes()) {
    if (node.type !== 'AssignmentExpression') continue;
    if (dottedName(node.left).startsWith('globalThis.')) return true;
  }
  return false;
}

const sample = (text: string) => sampleSource('src/sidecar/x.ts', text);

const relativeName = (file: string) => relative(SRC, file).replaceAll('\\', '/');

describe('the acquisition audit', () => {
  const files = readSources('src/sidecar', CODE);
  const short = (file: SourceFile) => file.name.slice('src/sidecar/'.length);

  it('no module holds a runtime owner, and nothing writes globalThis', () => {
    // The one runtime is a field of the application `app.ts` starts, never a module's variable.
    expect(files.length).toBeGreaterThan(500);
    const holders = files.flatMap((file) =>
      ownerHolders(file).map((name) => `${short(file)}: ${name}`)
    );
    expect(holders).toEqual([]);
    expect(files.filter(writesGlobal).map(short)).toEqual([]);
  });

  it('only the pool, the client factory and the worker client can build a MongoClient', () => {
    expect(files.filter(buildsClient).map(short).sort()).toEqual([
      'dataTransfer/workers/workerClient.ts',
      'providers/mongodb/client/connectionPool.ts',
      'providers/mongodb/client/mongoClientFactory.ts'
    ]);
  });
});

/*
 * The checks below read the code as Bun's transpiler prints it. The transpiler drops the comments,
 * the types and the type-only imports, so a name in a comment or in a type cannot pass or fail a
 * check.
 */

type Loader = 'ts' | 'tsx' | 'js' | 'jsx';

function loaderOf(file: string): Loader {
  if (file.endsWith('.tsx')) return 'tsx';
  if (file.endsWith('.jsx')) return 'jsx';
  return /\.[cm]?js$/.test(file) ? 'js' : 'ts';
}

const printers = new Map<Loader, Bun.Transpiler>();
const scanners = new Map<Loader, Bun.Transpiler>();

/** The code without its comments and types. */
function strippedCode(text: string, loader: Loader = 'ts'): string {
  let printer = printers.get(loader);
  if (!printer) {
    printer = new Bun.Transpiler({ loader });
    printers.set(loader, printer);
  }
  return printer.transformSync(text);
}

/** The module specifiers of each value import, re-export, dynamic import and `require`. */
function importSpecifiers(text: string, loader: Loader = 'ts'): string[] {
  let scanner = scanners.get(loader);
  if (!scanner) {
    scanner = new Bun.Transpiler({ loader, trimUnusedImports: false });
    scanners.set(loader, scanner);
  }
  return scanner.scanImports(text).map((entry) => entry.path);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The code imports a value from `providers/mongodb/script/mongoKernel`, under any alias. */
function importsKernel(text: string): boolean {
  return importSpecifiers(text).some((path) => /(^|\/)mongoKernel(\.[cm]?[jt]s)?$/.test(path));
}

/**
 * The code can build an executor: it names `createMongoQueryExecutor` (an alias import names it
 * too), or it imports the executor module by a namespace or a dynamic import.
 */
function reachesExecutorFactory(text: string): boolean {
  const code = strippedCode(text);
  return (
    /\bcreateMongoQueryExecutor\b/.test(code) ||
    /import\s*\*\s*as\s+[\w$]+\s+from\s*["'][^"']*mongoQueryExecutor["']/.test(code) ||
    /import\s*\(\s*["'][^"']*mongoQueryExecutor["']\s*\)/.test(code)
  );
}

/**
 * The receivers of each call to a method named `execute`, by a dot, an optional chain or a
 * bracket. A receiver is the name before the call, or `)` for a call on a call's result.
 */
function executeReceivers(text: string): string[] {
  const code = strippedCode(text);
  const receivers = [
    ...code.matchAll(/([\w$]+|\))\s*(?:\?\.|\.)\s*execute\s*\(/g),
    ...code.matchAll(/([\w$]+|\))\s*\[\s*["'`]execute["'`]\s*\]\s*\(/g)
  ].map((match) => match[1] as string);
  return [...new Set(receivers)].sort();
}

/** The code compiles or runs user code: the compiler, a `runIn*Context` call or `node:vm`. */
function runsUserCode(text: string): boolean {
  if (/\b(?:compileUserCode|runIn(?:New|This)?Context)\b/.test(strippedCode(text))) return true;
  return importSpecifiers(text).some((path) => path === 'vm' || path === 'node:vm');
}

/** The code names the coordinator in a value position. A type-only import does not count. */
function namesCoordinator(text: string): boolean {
  return /\b[qQ]ueryRunCoordinator\b/.test(strippedCode(text));
}

/** The body of the `tab.execute` route, as the transpiler prints it. */
function tabExecuteBody(text: string): string {
  const code = strippedCode(text);
  const start = code.indexOf('execute: procedure');
  if (start < 0) return '';
  const indent = code.slice(code.lastIndexOf('\n', start) + 1, start);
  const rest = code.slice(start);
  // The body ends where the next key at the same indent starts.
  const next = rest.search(new RegExp(`\\n${indent}[\\w$]+:`));
  return next < 0 ? rest : rest.slice(0, next);
}

/** The route hands the run to the coordinator. */
const COORDINATOR_RUN = /\bqueryRunCoordinator\s*\.\s*run\s*\(/;

/** A PostgreSQL driver, parser, client or ORM dialect, by its exact name. */
const POSTGRES_PACKAGE =
  /^(?:pg|pg-[\w.-]+|postgres(?:ql)?|postgres-[\w.-]+|@electric-sql\/pglite|@neondatabase\/serverless|@vercel\/postgres|drizzle-orm\/(?:pg-core|node-postgres|postgres-js|neon[\w-]*|pglite|vercel-postgres|pg-proxy)|kysely-(?:postgres|neon|pglite)[\w-]*)(?:\/.*)?$/i;

/** A package name with a PostgreSQL word in it, such as `@scope/pg`, `libpq` or `libpg-query`. */
const POSTGRES_WORD = /(^|[-/@])(pg|pglite|postgres|postgresql|libpq|libpg|pgsql)([-/]|$)/i;

/** The path aliases of this repo's tsconfig files: a specifier with one names a file here. */
const REPO_ALIAS = /^@(?:sidecar|shared|renderer)\//;

/**
 * A package specifier of the PostgreSQL family. A relative path or a repo alias is a file of this
 * repo (`@shared/providers/postgresql/` holds contracts, not a package); the reachability walk
 * resolves such a file and checks it against the adapter folder.
 */
function isPostgresPackage(specifier: string): boolean {
  if (specifier.startsWith('.') || specifier.startsWith('/') || REPO_ALIAS.test(specifier)) {
    return false;
  }
  return POSTGRES_PACKAGE.test(specifier) || POSTGRES_WORD.test(specifier);
}

/** Kysely's own PostgreSQL dialect, which `kysely` exports by name. */
const KYSELY_POSTGRES =
  /import\s*\{[^}]*\bPostgres(?:Dialect|Adapter|Driver|Introspector|QueryCompiler)\b[^}]*\}\s*from\s*["']kysely["']/;

/** The PostgreSQL modules the code imports, statically, dynamically or by `require`. */
function postgresImports(text: string, loader: Loader = 'ts'): string[] {
  const found = importSpecifiers(text, loader).filter(isPostgresPackage);
  if (KYSELY_POSTGRES.test(strippedCode(text, loader))) found.push('kysely (PostgreSQL dialect)');
  return found;
}

/** The folder of the PostgreSQL adapters. */
const POSTGRES_ADAPTERS = 'providers/postgresql/';

/** The folder in the adapters' folder whose files load no PostgreSQL package. */
const POSTGRES_CONTRACT = 'providers/postgresql/contract/';

/** A path from `src/sidecar/` names an adapter: under the adapters' folder, not under the contract. */
function isPostgresAdapter(path: string): boolean {
  return path.startsWith(POSTGRES_ADAPTERS) && !path.startsWith(POSTGRES_CONTRACT);
}

/** The `file: specifier` entries outside the adapters. */
function outsideAdapters(found: string[]): string[] {
  return found.filter(
    (entry) => !(entry.startsWith('sidecar/') && isPostgresAdapter(entry.slice('sidecar/'.length)))
  );
}

/** The reached adapter files and PostgreSQL packages. */
function sidecarBreaches(files: string[], packages: string[]): string[] {
  return [...files.filter(isPostgresAdapter), ...packages.filter(isPostgresPackage)];
}

/** A specifier of the parser packages, which only the parser adapter may import. */
const PARSER_PACKAGE = /^(?:pgsql-parser|libpg-query)(?:\/|$)/;

/** The file `specifier` names from `from`, or null for a package. */
function resolveLocal(from: string, specifier: string): string | null | undefined {
  let base: string;
  if (specifier.startsWith('@sidecar/')) base = join(SRC, specifier.slice('@sidecar/'.length));
  else if (specifier.startsWith('@shared/'))
    base = join(SRC, '..', 'shared', specifier.slice('@shared/'.length));
  else if (specifier.startsWith('.')) base = join(dirname(from), specifier);
  else return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')];
  // `undefined`: a local specifier with no file, which the walk reports.
  return candidates.find((path) => existsSync(path) && statSync(path).isFile());
}

/**
 * Every file and package the entries reach through value imports, re-exports, dynamic imports and
 * `require`. A type-only import is not followed: the bundle leaves it out.
 */
function reachedFrom(entries: string[]) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const unresolved: string[] = [];
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    if (!CODE.test(file)) continue;
    for (const specifier of importSpecifiers(readFileSync(file, 'utf8'), loaderOf(file))) {
      const target = resolveLocal(file, specifier);
      if (target === null) packages.add(specifier);
      else if (target === undefined) unresolved.push(`${relativeName(file)}: ${specifier}`);
      else queue.push(target);
    }
  }
  return { files: [...files].map(relativeName), packages: [...packages], unresolved };
}

/** The code builds a worker thread: `new Worker`, `new ns.Worker` or an alias of the class. */
function buildsWorker(text: string): boolean {
  const code = strippedCode(text);
  const names = ['Worker'];
  for (const match of code.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?worker_threads["']/g
  )) {
    for (const part of (match[1] ?? '').split(',')) {
      const alias = /^\s*Worker\s+as\s+([\w$]+)\s*$/.exec(part)?.[1];
      if (alias) names.push(alias);
    }
  }
  const alternatives = names.map(escapeRegExp).join('|');
  return new RegExp(`new\\s+(?:[\\w$]+\\s*\\.\\s*)?(?:${alternatives})\\s*\\(`).test(code);
}

/**
 * The composition layer: the runtime's own file and each engine's runtime file. Only these build an
 * owner or an executor.
 */
const COMPOSITION = /^providers\/(providerRuntime\.ts|([a-z]+)\/\2Runtime\.ts)$/;

/** The files of `files` outside the composition layer, and a second file for one thing. */
function compositionBreaches(name: string, files: readonly string[]): string[] {
  return [
    ...(files.length > 1 ? [`${name} is built in ${files.length} files`] : []),
    ...files.filter((file) => !COMPOSITION.test(file)).map((file) => `${file}: ${name}`)
  ];
}

/** The owners one runtime builds. Each class name is checked against its file. */
const RUNTIME_OWNERS = [
  'ConnectionPool',
  'MongoClientFactory',
  'SSHTunnelService',
  'AdminClients',
  'CatalogClients',
  'MonitoringClientPool',
  'QueryRunCoordinator'
];

/** The code builds the owner `name`: `new Name`, `new ns.Name` or `new` of an alias. */
function buildsOwner(text: string, name: string): boolean {
  const code = strippedCode(text);
  const names = [name];
  for (const match of code.matchAll(new RegExp(`\\b${name}\\s+as\\s+([\\w$]+)`, 'g'))) {
    if (match[1]) names.push(match[1]);
  }
  const alternatives = names.map(escapeRegExp).join('|');
  return new RegExp(`new\\s+(?:[\\w$]+\\s*\\.\\s*)?(?:${alternatives})\\b`).test(code);
}

describe('one run owner and no PostgreSQL in 2.0', () => {
  const sources = new Map(codeFiles(SRC).map((file) => [file, readFileSync(file, 'utf8')]));
  const matching = (test: (text: string) => boolean) =>
    [...sources]
      .filter(([, text]) => test(text))
      .map(([file]) => relativeName(file))
      .sort();

  it('only the executor and the preview import the kernel, under any name', () => {
    expect(matching(importsKernel)).toEqual([
      'providers/mongodb/script/mongoQueryExecutor.ts',
      'providers/mongodb/script/previewFeature.ts'
    ]);
  });

  it('only the composition layer builds an executor, and only the coordinator runs one', () => {
    const builders = matching(reachesExecutorFactory).filter(
      (file) => file !== 'providers/mongodb/script/mongoQueryExecutor.ts'
    );
    expect(compositionBreaches('the MongoDB executor', builders)).toEqual([]);
    // The control: the scan finds MongoDB's runtime, which builds it.
    expect(builders).toEqual(['providers/mongodb/mongodbRuntime.ts']);
    const callers = Object.fromEntries(
      [...sources]
        .map(([file, text]) => [relativeName(file), executeReceivers(text)] as const)
        .filter(([, receivers]) => receivers.length > 0)
    );
    // The approval broker calls `entry.execute`, the approved tool's own callback. It is not a
    // `QueryExecutor`. `markBoundValues` is the executor the runtime registers around a SQL
    // engine's own: it calls that one's `execute` inside the coordinator's call, and only marks the
    // result.
    expect(callers).toEqual({
      'mcp/approval/approvalExecution.ts': ['entry'],
      'providers/run/queryRunCoordinator.ts': ['executor'],
      'providers/sql/run/sqlBoundValues.ts': ['executor']
    });
  });

  it('only the compiler and the script worker compile or run user code', () => {
    // `scriptFunctions.ts` parses a function's source and runs none of it. `scriptValues.ts` makes
    // an empty object in a realm of its own.
    expect(matching(runsUserCode)).toEqual([
      'providers/mongodb/script/worker/compileUserCode.ts',
      'providers/mongodb/script/worker/scriptFunctions.ts',
      'providers/mongodb/script/worker/scriptValues.ts',
      'providers/mongodb/script/worker/scriptWorkerMain.ts'
    ]);
  });

  it('no executor and no file under providers/mongodb/script reaches the coordinator', () => {
    const executorFiles = [...sources]
      .filter(
        ([file, text]) =>
          relativeName(file).startsWith('providers/mongodb/script/') ||
          (relativeName(file) !== 'providers/run/queryRunCoordinator.ts' &&
            /:\s*QueryExecutor\s*</.test(sampleSource(file, text).code))
      )
      .map(([file]) => relativeName(file));
    // The control: the scan covers the Mongo executor.
    expect(executorFiles).toContain('providers/mongodb/script/mongoQueryExecutor.ts');
    // And the files typed as executors, which the type annotation finds.
    expect(executorFiles).toContain('providers/postgresql/run/postgresqlExecutor.ts');
    expect(
      executorFiles.filter((file) => namesCoordinator(sources.get(join(SRC, file)) ?? ''))
    ).toEqual([]);
  });

  it('the user run route hands the run to the coordinator', () => {
    const body = tabExecuteBody(readFileSync(join(SRC, 'query/mongodbTabs.ts'), 'utf8'));
    expect(body.startsWith('execute: procedure')).toBe(true);
    expect(body).toMatch(COORDINATOR_RUN);
  });

  it('the composition layer builds each owner once, and nothing else builds one', () => {
    for (const name of RUNTIME_OWNERS) {
      const files = matching((text) => buildsOwner(text, name));
      expect(compositionBreaches(name, files)).toEqual([]);
      // The control: each owner is built somewhere.
      expect({ name, built: files.length }).toEqual({ name, built: 1 });
    }
  });

  it('the composition rule finds an owner built outside it, or built in two files', () => {
    expect(compositionBreaches('ConnectionPool', ['query/rogueFeature.ts'])).toEqual([
      'query/rogueFeature.ts: ConnectionPool'
    ]);
    expect(
      compositionBreaches('SSHTunnelService', [
        'providers/providerRuntime.ts',
        'providers/redis/redisRuntime.ts'
      ])
    ).toEqual(['SSHTunnelService is built in 2 files']);
    expect(compositionBreaches('AdminClients', ['providers/mongodb/adminRuntime.ts'])).toEqual([
      'providers/mongodb/adminRuntime.ts: AdminClients'
    ]);
    expect(buildsOwner('const p = new ConnectionPool(t);', 'ConnectionPool')).toBe(true);
    expect(reachesExecutorFactory('createMongoQueryExecutor({});')).toBe(true);
  });

  it('only the worker helper and the script pool build a worker thread', () => {
    expect(matching(buildsWorker)).toEqual([
      'dataTransfer/workers/workerUtils.ts',
      'providers/mongodb/script/worker/scriptPool.ts'
    ]);
  });

  it('only the PostgreSQL adapters import a PostgreSQL package', () => {
    const found = codeFiles(join(SRC, '..')).flatMap((file) =>
      postgresImports(readFileSync(file, 'utf8'), loaderOf(file)).map(
        (specifier) => `${relative(join(SRC, '..'), file).replaceAll('\\', '/')}: ${specifier}`
      )
    );
    expect(outsideAdapters(found)).toEqual([]);
    // The control: the scan sees the adapters' own imports.
    expect(found).toContain(
      'sidecar/providers/postgresql/statements/postgresqlParser.ts: pgsql-parser'
    );
    // The control: the same scan sees the MongoDB driver and the renderer's React.
    const seen = new Set(
      codeFiles(join(SRC, '..')).flatMap((file) =>
        importSpecifiers(readFileSync(file, 'utf8'), loaderOf(file))
      )
    );
    expect(seen.has('mongodb')).toBe(true);
    expect(seen.has('react')).toBe(true);
  });

  it('the worker entry reaches no PostgreSQL adapter or package', () => {
    const reached = reachedFrom([join(SRC, 'workerEntry.ts')]);
    expect(reached.unresolved).toEqual([]);
    expect(sidecarBreaches(reached.files, reached.packages)).toEqual([]);
    expect(reached.files).toContain('dataTransfer/workers/workerClient.ts');
  });

  it('the sidecar reaches the driver and the parser through the provider modules', () => {
    const reached = reachedFrom([join(SRC, 'index.ts')]);
    expect(reached.unresolved).toEqual([]);
    // The driver, its cursor, the parser and its WASM.
    expect(reached.packages.filter(isPostgresPackage).sort()).toEqual([
      'libpg-query/wasm/libpg-query.wasm',
      'pg',
      'pg-cursor',
      'pgsql-parser'
    ]);
    expect(reached.files).toContain('providers/postgresql/statements/postgresqlParser.ts');
    // Only these modules outside the adapters import from them, by code.
    const importers = codeFiles(SRC)
      .filter((file) => !isPostgresAdapter(relative(SRC, file).replaceAll('\\', '/')))
      .filter((file) =>
        importSpecifiers(readFileSync(file, 'utf8'), loaderOf(file)).some((specifier) => {
          const target = resolveLocal(file, specifier);
          return (
            typeof target === 'string' &&
            isPostgresAdapter(relative(SRC, target).replaceAll('\\', '/'))
          );
        })
      )
      .map((file) => relative(SRC, file).replaceAll('\\', '/'))
      .sort();
    // The profile routes reach the PostgreSQL test through the test log module. The runtime's
    // PostgreSQL run wiring imports adapters by value, so it sits with them in `run/`.
    expect(importers).toEqual(['providers/connectionTestLog.ts', 'providers/providerRuntime.ts']);
    // Every alias resolved to a file: an alias left as a package would end the walk there.
    expect(reached.packages.filter((name) => /^@(?:sidecar|shared)\//.test(name))).toEqual([]);
    // The control: the walk reaches the runtime, a worker and the MongoDB driver.
    expect(reached.files).toContain('providers/providerRuntime.ts');
    expect(reached.files).toContain('dataTransfer/workers/workerClient.ts');
    expect(reached.packages).toContain('mongodb');
  });

  it('only the parser adapter imports the parser packages', () => {
    const importers = codeFiles(join(SRC, '..'))
      .filter((file) =>
        importSpecifiers(readFileSync(file, 'utf8'), loaderOf(file)).some((specifier) =>
          PARSER_PACKAGE.test(specifier)
        )
      )
      .map((file) => relative(join(SRC, '..'), file).replaceAll('\\', '/'));
    expect(importers).toEqual(['sidecar/providers/postgresql/statements/postgresqlParser.ts']);
  });

  it('the PostgreSQL dependencies are the pinned set, each exact', () => {
    const pkg = JSON.parse(readFileSync(join(SRC, '../../package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const entries = [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies'
    ].flatMap((field) =>
      Object.entries(pkg[field] ?? {}).map(([name, range]) => [field, name, range])
    );
    // The control: the read sees the packages.
    expect(entries.map(([, name]) => name)).toContain('mongodb');
    expect(entries.filter(([, name]) => isPostgresPackage(name as string)).sort()).toEqual([
      ['dependencies', 'libpg-query', '18.3.0'],
      ['dependencies', 'pg', '8.23.1'],
      ['dependencies', 'pg-cursor', '2.22.1'],
      ['dependencies', 'pgsql-parser', '18.4.10'],
      ['devDependencies', '@types/pg', '8.23.1'],
      ['devDependencies', '@types/pg-cursor', '2.7.2']
    ]);
  });
});

describe('the audit scanners catch each way past them', () => {
  it('a holder typed or built as an owner, and a globalThis write', () => {
    expect(ownerHolders(sample('let latestPool: ConnectionPool | null = null;'))).toEqual([
      'latestPool'
    ]);
    expect(ownerHolders(sample('export const pool = new ConnectionPool(deps);'))).toEqual(['pool']);
    expect(ownerHolders(sample('function f() { const pool: ConnectionPool = make(); }'))).toEqual(
      []
    );
    expect(ownerHolders(sample('// let pool: ConnectionPool;\nexport {};'))).toEqual([]);
    expect(writesGlobal(sample('(globalThis as any).monghoulPool = connectionPool;'))).toBe(true);
    expect(writesGlobal(sample("globalThis['pool'] = pool;"))).toBe(true);
    expect(writesGlobal(sample('if (globalThis.fetch === undefined) f();'))).toBe(false);
  });

  it('a client built by alias, static connect, namespace, require or dynamic import', () => {
    const caught = [
      "import { MongoClient as Client } from 'mongodb';\nnew Client(uri);",
      "import { MongoClient } from 'mongodb';\nawait MongoClient.connect(uri);",
      "import * as mongodb from 'mongodb';\nnew mongodb.MongoClient(uri);",
      "import mongodb from 'mongodb';",
      "const { MongoClient } = require('mongodb');",
      "const { MongoClient } = await import('mongodb');",
      "export { MongoClient } from 'mongodb';"
    ]
      .map(sample)
      .map(buildsClient);
    expect(caught).toEqual([true, true, true, true, true, true, true]);
  });

  it('a type import, a URL string or a comment builds nothing', () => {
    const missed = [
      "import type { MongoClient } from 'mongodb';",
      "import { type MongoClient, ObjectId } from 'mongodb';",
      "const uri = 'mongodb://localhost:27017';",
      '// new MongoClient(uri) was here\nexport {};'
    ]
      .map(sample)
      .map(buildsClient);
    expect(missed).toEqual([false, false, false, false]);
  });
});

describe('the reachability walk', () => {
  it('a reached adapter file or PostgreSQL package is a breach', () => {
    expect(
      sidecarBreaches(
        [
          'query/run.ts',
          'providers/postgresql/statements/postgresqlParser.ts',
          'providers/postgresql/contract/postgresqlx.ts'
        ],
        ['mongodb', 'pg', '@pgsql/types']
      )
    ).toEqual(['providers/postgresql/statements/postgresqlParser.ts', 'pg', '@pgsql/types']);
    expect(
      ['pgsql-parser', 'libpg-query/wasm/libpg-query.wasm', 'pg'].map((name) =>
        PARSER_PACKAGE.test(name)
      )
    ).toEqual([true, true, false]);
  });

  it('an adapter is a file under the adapters folder and not under the contract', () => {
    // An outside file that imports the first path breaks the importers rule; one that imports a
    // contract file or a providers root file does not.
    expect(
      [
        'providers/postgresql/run/x.ts',
        'providers/postgresql/contract/y.ts',
        'providers/postgresqlz.ts',
        'query/run.ts'
      ].filter(isPostgresAdapter)
    ).toEqual(['providers/postgresql/run/x.ts']);
  });

  it('a PostgreSQL import outside the adapters breaks the rule, in the sidecar or the renderer', () => {
    expect(
      outsideAdapters([
        'sidecar/providers/postgresql/statements/postgresqlParser.ts: pgsql-parser',
        'sidecar/providers/postgresql/contract/postgresqlx.ts: pg',
        'sidecar/query/run.ts: pg',
        'renderer/logic/a.ts: pg-cursor'
      ])
    ).toEqual([
      'sidecar/providers/postgresql/contract/postgresqlx.ts: pg',
      'sidecar/query/run.ts: pg',
      'renderer/logic/a.ts: pg-cursor'
    ]);
  });

  it('follows static, dynamic, re-export and require imports, and not a type-only import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-reach-'));
    try {
      mkdirSync(join(dir, 'sub'));
      const files: Record<string, string> = {
        'entry.ts': "import { a } from './a';\nimport type { T } from './typed';\nexport { a };",
        'a.ts': "export const a = () => import('./sub');",
        'sub/index.ts': "export * from '../b';\nconst c = require('./c');",
        'b.ts': "import { Pool } from 'pg';\nexport { Pool };",
        'sub/c.ts': "import './missing';\nexport const c = 1;",
        'typed.ts': "import 'pgsql-parser';\nexport type T = number;"
      };
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
      const reached = reachedFrom([join(dir, 'entry.ts')]);
      // `reachedFrom` names a file relative to `src/sidecar`; keep the part inside the fixture.
      const tail = (file: string) =>
        file.slice(file.indexOf(basename(dir)) + basename(dir).length + 1);
      expect(reached.files.map(tail).sort()).toEqual([
        'a.ts',
        'b.ts',
        'entry.ts',
        'sub/c.ts',
        'sub/index.ts'
      ]);
      expect(reached.packages).toEqual(['pg']);
      expect(reached.unresolved.map((entry) => entry.split(': ')[1])).toEqual(['./missing']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the scanners catch each way past them', () => {
  it('a kernel import by alias, namespace, dynamic import or require', () => {
    const caught = [
      "import { runMongoKernel as kernel } from './execution/mongoKernel';\nkernel(input);",
      "import * as k from '../query/execution/mongoKernel.ts';\nk.runMongoKernel(input);",
      "const { runMongoKernel } = await import('./mongoKernel');",
      "const k = require('./execution/mongoKernel');"
    ].map(importsKernel);
    expect(caught).toEqual([true, true, true, true]);
    const missed = [
      "import type { MongoKernelInput } from './execution/mongoKernel';",
      '// runMongoKernel(input) from ./execution/mongoKernel'
    ].map(importsKernel);
    expect(missed).toEqual([false, false]);
  });

  it('a second executor by name, alias, namespace or dynamic import', () => {
    const caught = [
      'createMongoQueryExecutor(deps).execute(input, ctx);',
      "import { createMongoQueryExecutor as make } from './execution/mongoQueryExecutor';",
      "import * as m from './execution/mongoQueryExecutor';\nm.create(deps);",
      "const m = await import('./execution/mongoQueryExecutor');"
    ].map(reachesExecutorFactory);
    expect(caught).toEqual([true, true, true, true]);
    expect(reachesExecutorFactory('// createMongoQueryExecutor is not used here')).toBe(false);
  });

  it('an execute call by dot, optional chain or bracket, and not in a comment', () => {
    const caught = [
      'await executor.execute(input, ctx);',
      'await other?.execute(input, ctx);',
      "await mine['execute'](input, ctx);",
      'await createMongoQueryExecutor(deps).execute(input, ctx);'
    ].map(executeReceivers);
    expect(caught).toEqual([['executor'], ['other'], ['mine'], [')']]);
    expect(executeReceivers('// executor.execute(input) is the coordinator job')).toEqual([]);
    expect(executeReceivers('const execute = (x: number) => x;')).toEqual([]);
  });

  it('user code compiled or run outside the kernel', () => {
    const caught = [
      "import { compileUserCode as compile } from './execution/compileUserCode';",
      'script.runInContext(context);',
      'vm.runInNewContext(code, {});',
      "import { Script } from 'node:vm';\nnew Script(code);"
    ].map(runsUserCode);
    expect(caught).toEqual([true, true, true, true]);
    expect(runsUserCode('/* compileUserCode and runInContext */')).toBe(false);
  });

  it('a coordinator reached from an executor, but not a type-only import of its module', () => {
    expect(
      namesCoordinator(
        "import { queryRunCoordinator } from '../../providers/queryRunCoordinator';\nqueryRunCoordinator.run(x);"
      )
    ).toBe(true);
    expect(namesCoordinator('await ctx.queryRunCoordinator.run(input);')).toBe(true);
    expect(namesCoordinator('const c = new QueryRunCoordinator(deps);')).toBe(true);
    expect(
      namesCoordinator(
        "import type { QueryExecutor } from '../../providers/queryRunCoordinator';\nconst e: QueryExecutor<A, B, C, D> = make();"
      )
    ).toBe(false);
    expect(namesCoordinator('// the queryRunCoordinator owns the run')).toBe(false);
  });

  it('a route body that names the coordinator only in a comment fails', () => {
    const route = (call: string) =>
      `export const r = router({\n    execute: procedure.mutation(async () => {\n      ${call}\n    }),\n    other: procedure.query(() => 1)\n  });`;
    expect(tabExecuteBody(route('await queryRunCoordinator.run(input);'))).toMatch(COORDINATOR_RUN);
    const bypass = tabExecuteBody(
      route('// queryRunCoordinator.run(input)\n      await secondRunOwner.run(input);')
    );
    expect(bypass.startsWith('execute: procedure')).toBe(true);
    expect(bypass).not.toMatch(COORDINATOR_RUN);
    expect(bypass).not.toContain('other: procedure');
  });

  it('each PostgreSQL package, by static, dynamic, side-effect or require import', () => {
    const fixtures = [
      "import { Pool } from 'pg';",
      "import 'pg-native';",
      "const { Client } = require('pg');",
      "const sql = (await import('postgres')).default;",
      "import { PGlite } from '@electric-sql/pglite';",
      "import { neon } from '@neondatabase/serverless';",
      "import { sql } from '@vercel/postgres';",
      "export * from 'drizzle-orm/pg-core';",
      "import { drizzle } from 'drizzle-orm/node-postgres';",
      "import { drizzle } from 'drizzle-orm/postgres-js';",
      "import { drizzle } from 'drizzle-orm/neon-http';",
      "import { drizzle } from 'drizzle-orm/pglite';",
      "import { PostgresJSDialect } from 'kysely-postgres-js';",
      "import { Kysely, PostgresDialect } from 'kysely';\nnew Kysely({ dialect: new PostgresDialect({}) });"
    ];
    expect(fixtures.map((text) => postgresImports(text).length)).toEqual(fixtures.map(() => 1));
  });

  it('SQLite, a repo file, a type import, a URL string or a comment is not PostgreSQL', () => {
    const missed = [
      "import { drizzle } from 'drizzle-orm/bun-sqlite';",
      "import { sqliteTable } from 'drizzle-orm/sqlite-core';",
      "import { parse } from './pg';",
      "import { PG_PORT } from '@shared/providers/postgresql/postgresqlLimits';",
      "import type { Pool } from 'pg';",
      "const uri = 'postgres://localhost:5432';",
      "// import { Pool } from 'pg';",
      "import { Kysely, SqliteDialect } from 'kysely';\nnew Kysely({ dialect: new SqliteDialect({}) });"
    ].map((text) => postgresImports(text));
    expect(missed).toEqual([[], [], [], [], [], [], [], []]);
    // A scoped package that only looks like an alias is still a package.
    expect(['@sharedx/pg', '@sidecar-pg/pg'].map(isPostgresPackage)).toEqual([true, true]);
    expect(
      ['pg', '@types/pg', 'postgres', 'libpq', 'libpg-query', 'pgsql-parser', '@pgsql/types'].map(
        isPostgresPackage
      )
    ).toEqual([true, true, true, true, true, true, true]);
    expect(['mongodb', 'drizzle-orm', 'pgpass-not-a-word'].map(isPostgresPackage)).toEqual([
      false,
      false,
      false
    ]);
  });

  it('a worker built by name, namespace or alias, and not in a comment', () => {
    const caught = [
      'const worker = new Worker(path);',
      "import * as threads from 'node:worker_threads';\nnew threads.Worker(path);",
      "import { Worker as Thread } from 'node:worker_threads';\nnew Thread(path);"
    ].map(buildsWorker);
    expect(caught).toEqual([true, true, true]);
    const missed = [
      '// new Worker(path) was here',
      "import { parentPort } from 'node:worker_threads';\nparentPort?.postMessage(1);"
    ].map(buildsWorker);
    expect(missed).toEqual([false, false]);
  });

  it('an owner built by name, namespace or alias, and not by a type or a comment', () => {
    const caught = [
      'const pool = new ConnectionPool(tunnel, operations);',
      "import * as pools from '../platform/connectionPool';\nnew pools.ConnectionPool(a, b);",
      "import { ConnectionPool as Pool } from '../platform/connectionPool';\nnew Pool(a, b);"
    ].map((text) => buildsOwner(text, 'ConnectionPool'));
    expect(caught).toEqual([true, true, true]);
    const missed = [
      '// new ConnectionPool(tunnel) was here',
      "import type { ConnectionPool } from '../platform/connectionPool';\nlet pool: ConnectionPool;",
      'const pool = new ConnectionPoolStats();'
    ].map((text) => buildsOwner(text, 'ConnectionPool'));
    expect(missed).toEqual([false, false, false]);
  });
});
