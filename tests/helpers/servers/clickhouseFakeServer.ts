/**
 * A fake ClickHouse HTTP server for the catalog unit tests. It answers the probe, lists databases
 * and objects from arrays with the keyset rules of the real queries, and answers any other query
 * from a scripted rule. It never runs SQL.
 */

/** One value of a reply row: text, raw bytes (not escaped), a Bool or a null. */
export type Cell = string | Uint8Array | boolean | null;

export interface FakeRequest {
  query: string;
  url: URL;
}

export interface FakeRule {
  /** The rule answers a query that holds this text. */
  match: string;
  rows?: Cell[][];
  /** A server error code; the reply is the error. */
  error?: number;
}

export interface FakeObject {
  name: Uint8Array;
  kind: string;
}

const enc = new TextEncoder();

export const hexOf = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('hex').toUpperCase();

function cellBytes(cell: Cell): Uint8Array {
  if (cell === null) return enc.encode('null');
  if (typeof cell === 'boolean') return enc.encode(String(cell));
  if (typeof cell === 'string') return enc.encode(JSON.stringify(cell));
  return new Uint8Array([0x22, ...cell, 0x22]);
}

function typeOf(cell: Cell): string {
  if (cell === null) return 'Nullable(String)';
  return typeof cell === 'boolean' ? 'Bool' : 'String';
}

/** A `JSONCompactEachRowWithNamesAndTypes` body of the rows. */
export function chBody(rows: Cell[][], width = rows[0]?.length ?? 1): Uint8Array {
  const names = Array.from({ length: width }, (_, i) => `c${i}`);
  const types = Array.from({ length: width }, (_, i) => typeOf(rows[0]?.[i] ?? ''));
  const out: number[] = [...enc.encode(`${JSON.stringify(names)}\n${JSON.stringify(types)}\n`)];
  for (const row of rows) {
    out.push(0x5b);
    row.forEach((cell, i) => {
      if (i > 0) out.push(0x2c);
      out.push(...cellBytes(cell));
    });
    out.push(0x5d, 0x0a);
  }
  return new Uint8Array(out);
}

const byBytes = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function listOf(text: string): string[] {
  return [...text.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1] ?? '');
}

export interface FakeClickhouse {
  port: number;
  log: FakeRequest[];
  databases: Uint8Array[];
  objects: FakeObject[];
  rules: FakeRule[];
  delayMs: number;
  reset(): void;
  stop(): void;
}

export function startFakeClickhouse(): FakeClickhouse {
  const state = {
    log: [] as FakeRequest[],
    databases: [] as Uint8Array[],
    objects: [] as FakeObject[],
    rules: [] as FakeRule[],
    delayMs: 0
  };
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const query = await request.text();
      if (query.includes("getSetting('readonly')")) return new Response('0\n');
      state.log.push({ query, url });
      if (state.delayMs > 0) await Bun.sleep(state.delayMs);
      const param = (name: string) => url.searchParams.get(`param_${name}`) ?? '';
      const rule = state.rules.find((candidate) => query.includes(candidate.match));
      if (rule?.error !== undefined) {
        return new Response(`Code: ${rule.error}. DB::Exception: scripted error. (SCRIPTED)`, {
          status: 500,
          headers: { 'X-ClickHouse-Exception-Code': String(rule.error) }
        });
      }
      if (rule) return new Response(chBody(rule.rows ?? [], rule.rows?.[0]?.length ?? 1));
      if (query.includes('SELECT count() FROM system.databases')) {
        return new Response(chBody([['1']]));
      }
      if (query.includes('FROM system.databases')) {
        const limit = Number(param('limit') || '1000');
        const first = param('first') === '1';
        const show = param('show') === '1';
        const system = listOf(param('system'));
        const rows = [...state.databases]
          .sort(byBytes)
          .filter((name) => first || hexOf(name) > param('after'))
          .filter((name) => show || !system.includes(Buffer.from(name).toString()))
          .slice(0, limit)
          .map((name): Cell[] => [name, hexOf(name), 'Atomic', '']);
        return new Response(chBody(rows, 4));
      }
      if (query.includes('ORDER BY name, kind LIMIT')) {
        const limit = Number(param('limit') || '1000');
        const first = param('first') === '1';
        const kinds = listOf(param('kinds'));
        const afterHex = param('afterHex');
        const afterKind = param('afterKind');
        const rows = [...state.objects]
          .sort(
            (a, b) => byBytes(a.name, b.name) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
          )
          .filter((object) => kinds.includes(object.kind))
          .filter(
            (object) =>
              first ||
              hexOf(object.name) > afterHex ||
              (hexOf(object.name) === afterHex && object.kind > afterKind)
          )
          .slice(0, limit)
          .map((object): Cell[] => [
            object.name,
            hexOf(object.name),
            object.kind,
            'MergeTree',
            '',
            '5',
            '10'
          ]);
        return new Response(chBody(rows, 7));
      }
      return new Response(chBody([]));
    }
  });
  return {
    port: server.port as number,
    get log() {
      return state.log;
    },
    get databases() {
      return state.databases;
    },
    set databases(value) {
      state.databases = value;
    },
    get objects() {
      return state.objects;
    },
    set objects(value) {
      state.objects = value;
    },
    get rules() {
      return state.rules;
    },
    set rules(value) {
      state.rules = value;
    },
    get delayMs() {
      return state.delayMs;
    },
    set delayMs(value) {
      state.delayMs = value;
    },
    reset() {
      state.log = [];
      state.databases = [];
      state.objects = [];
      state.rules = [];
      state.delayMs = 0;
    },
    stop() {
      server.stop(true);
    }
  };
}
