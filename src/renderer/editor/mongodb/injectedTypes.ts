/**
 * Type definitions injected into Monaco for the libraries the query sandbox provides (faker, luxon,
 * dayjs, lodash). The `editor-injected-types` Vite plugin loads the `.d.ts` files from
 * node_modules, so the types match the installed versions. Each is registered under a path that
 * mirrors `node_modules`, so relative imports resolve, and a final ambient block declares the
 * sandbox globals.
 */
export interface InjectedTypeFile {
  filename: string;
  content: string;
}

function pkgJSON(name: string, types: string): string {
  return JSON.stringify({ name, main: types.replace(/\.d\.ts$/, '.js'), types });
}

/**
 * A dynamic import, because `EDITOR_INJECTED_TYPES` is about 1.7 MB of `.d.ts` source that would
 * otherwise sit in the editor's chunk on the query tab's path. The only caller registers them with
 * `addExtraLib` after the editor mounts, and the TS worker consumes them asynchronously, so
 * awaiting a chunk delays only autocomplete.
 */
export async function buildInjectedTypeFiles(): Promise<InjectedTypeFile[]> {
  const { EDITOR_INJECTED_TYPES: T } = await import('virtual:editor-injected-types');
  return [
    // --- @faker-js/faker (dist .d.ts files mounted via the `tree:` slurp below;
    //     the core chunk filename is content-hashed, so it isn't hardcoded) ---
    {
      filename: 'file:///node_modules/@faker-js/faker/package.json',
      content: pkgJSON('@faker-js/faker', 'dist/index.d.ts')
    },

    // --- luxon (types from @types/luxon, mounted at the luxon package path) ---
    {
      filename: 'file:///node_modules/luxon/package.json',
      content: pkgJSON('luxon', 'index.d.ts')
    },
    { filename: 'file:///node_modules/luxon/index.d.ts', content: T['luxon/index']! },
    { filename: 'file:///node_modules/luxon/src/luxon.d.ts', content: T['luxon/luxon']! },
    { filename: 'file:///node_modules/luxon/src/datetime.d.ts', content: T['luxon/datetime']! },
    { filename: 'file:///node_modules/luxon/src/duration.d.ts', content: T['luxon/duration']! },
    { filename: 'file:///node_modules/luxon/src/info.d.ts', content: T['luxon/info']! },
    { filename: 'file:///node_modules/luxon/src/interval.d.ts', content: T['luxon/interval']! },
    { filename: 'file:///node_modules/luxon/src/misc.d.ts', content: T['luxon/misc']! },
    { filename: 'file:///node_modules/luxon/src/settings.d.ts', content: T['luxon/settings']! },
    { filename: 'file:///node_modules/luxon/src/zone.d.ts', content: T['luxon/zone']! },
    { filename: 'file:///node_modules/luxon/src/_util.d.ts', content: T['luxon/util']! },

    {
      filename: 'file:///node_modules/dayjs/package.json',
      content: pkgJSON('dayjs', 'index.d.ts')
    },
    { filename: 'file:///node_modules/dayjs/index.d.ts', content: T['dayjs/index']! },
    { filename: 'file:///node_modules/dayjs/locale/index.d.ts', content: T['dayjs/localeIndex']! },
    { filename: 'file:///node_modules/dayjs/locale/types.d.ts', content: T['dayjs/localeTypes']! },
    {
      filename: 'file:///node_modules/dayjs/plugin/utc.d.ts',
      content: T['dayjs/plugin/utc']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/timezone.d.ts',
      content: T['dayjs/plugin/timezone']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/relativeTime.d.ts',
      content: T['dayjs/plugin/relativeTime']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/duration.d.ts',
      content: T['dayjs/plugin/duration']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/isBetween.d.ts',
      content: T['dayjs/plugin/isBetween']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/isSameOrAfter.d.ts',
      content: T['dayjs/plugin/isSameOrAfter']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/isSameOrBefore.d.ts',
      content: T['dayjs/plugin/isSameOrBefore']!
    },
    {
      filename: 'file:///node_modules/dayjs/plugin/weekOfYear.d.ts',
      content: T['dayjs/plugin/weekOfYear']!
    },

    // --- lodash (types from @types/lodash, mounted at the lodash package path) ---
    {
      filename: 'file:///node_modules/lodash/package.json',
      content: pkgJSON('lodash', 'index.d.ts')
    },
    { filename: 'file:///node_modules/lodash/index.d.ts', content: T['lodash/index']! },
    { filename: 'file:///node_modules/lodash/common/common.d.ts', content: T['lodash/common']! },
    { filename: 'file:///node_modules/lodash/common/array.d.ts', content: T['lodash/array']! },
    {
      filename: 'file:///node_modules/lodash/common/collection.d.ts',
      content: T['lodash/collection']!
    },
    { filename: 'file:///node_modules/lodash/common/date.d.ts', content: T['lodash/date']! },
    {
      filename: 'file:///node_modules/lodash/common/function.d.ts',
      content: T['lodash/function']!
    },
    { filename: 'file:///node_modules/lodash/common/lang.d.ts', content: T['lodash/lang']! },
    { filename: 'file:///node_modules/lodash/common/math.d.ts', content: T['lodash/math']! },
    { filename: 'file:///node_modules/lodash/common/number.d.ts', content: T['lodash/number']! },
    { filename: 'file:///node_modules/lodash/common/object.d.ts', content: T['lodash/object']! },
    { filename: 'file:///node_modules/lodash/common/seq.d.ts', content: T['lodash/seq']! },
    { filename: 'file:///node_modules/lodash/common/string.d.ts', content: T['lodash/string']! },
    { filename: 'file:///node_modules/lodash/common/util.d.ts', content: T['lodash/util']! },
    { filename: 'file:///node_modules/lodash/fp.d.ts', content: T['lodash/fp']! },

    // --- faker + zod + bson (directory trees, entries keyed `tree:...`) ---
    //
    // The Vite plugin slurps every .d.ts under these trees and keys them by
    // their path relative to node_modules/. We re-emit them at the same
    // relative path under `file:///node_modules/` so TS's module resolver
    // resolves imports between split files the way it would on disk.
    ...Object.entries(T)
      .filter(([k]) => k.startsWith('tree:'))
      .map(([k, content]) => ({
        filename: `file:///node_modules/${k.slice('tree:'.length)}`,
        content
      }))
  ];
}

/**
 * Ambient declarations for the sandbox globals, written as a module (`export {}`) so normal
 * `import`s pull in the types and `declare global` exposes each name.
 */
/**
 * Global aliases for the BSON classes the sandbox declarations use: the real \`bson\` classes, so
 * hover on \`BinData(0, "AA==")\` shows the full class API.
 */
export const SANDBOX_BSON_ALIASES = `
import type {
  Binary as BsonBinary,
  Long as BsonLong,
  Code as BsonCodeClass,
  Decimal128 as BsonDecimal128,
  Double as BsonDouble,
  Int32 as BsonInt32,
  UUID as BsonUUIDClass,
  Timestamp as BsonTimestampClass,
  MinKey as BsonMinKeyClass,
  MaxKey as BsonMaxKeyClass,
  DBRef as BsonDBRefClass,
  ObjectId as BsonObjectIdClass
} from 'bson';

declare global {
  type Binary = BsonBinary;
  type Long = BsonLong;
  type Code = BsonCodeClass;
  type Decimal128 = BsonDecimal128;
  type Double = BsonDouble;
  type Int32 = BsonInt32;
  type UUID = BsonUUIDClass;
  type Timestamp = BsonTimestampClass;
  type MinKey = BsonMinKeyClass;
  type MaxKey = BsonMaxKeyClass;
  type DBRef = BsonDBRefClass;
  type ObjectId = BsonObjectIdClass;
}

export {};
`;

export const SANDBOX_GLOBALS_TYPES = `
import type { Faker } from '@faker-js/faker';
import type * as Luxon from 'luxon';
import type DayjsStatic from 'dayjs';
import type { LoDashStatic } from 'lodash';
import type LodashFp from 'lodash/fp';
import { z as ZodNamespace } from 'zod';
import type * as BSONModule from 'bson';

declare global {
  const faker: Faker;
  const luxon: typeof Luxon;
  const dayjs: typeof DayjsStatic;
  const _: LoDashStatic;
  const _fp: typeof LodashFp;
  const z: typeof ZodNamespace;
  const BSON: typeof BSONModule;
  function toEJSON(
    obj: unknown,
    options?: { relaxed?: boolean; legacy?: boolean; useBigInt64?: boolean; indent?: number | string }
  ): string;
}

export {};
`;

/**
 * The Web APIs the query sandbox provides, declared by hand. The `webworker` lib would type them
 * but also bring a huge worker global scope that does not exist in the sandbox, and a position
 * should offer only what is usable there. No built-in lib is "es2020 plus these". The list is
 * `getShellGlobals`' own: keep the two in step, because a declared global the sandbox does not pass
 * throws at runtime. The shapes are minimal: `fetch` returns enough of a `Response` to chain
 * `.json()` and `.text()`.
 */
export const SANDBOX_WEB_GLOBALS_TYPES = `
declare global {
  interface SandboxHeaders {
    get(name: string): string | null;
    has(name: string): boolean;
    forEach(callback: (value: string, key: string) => void): void;
  }

  interface SandboxResponse {
    readonly ok: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly url: string;
    readonly headers: SandboxHeaders;
    json(): Promise<any>;
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
  }

  function fetch(
    input: string | URL,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string | ArrayBuffer | Blob;
      signal?: AbortSignal;
      redirect?: 'follow' | 'error' | 'manual';
    }
  ): Promise<SandboxResponse>;

  class URL {
    constructor(url: string, base?: string | URL);
    hash: string;
    host: string;
    hostname: string;
    href: string;
    readonly origin: string;
    password: string;
    pathname: string;
    port: string;
    protocol: string;
    search: string;
    readonly searchParams: URLSearchParams;
    username: string;
    toString(): string;
    toJSON(): string;
  }

  class URLSearchParams {
    constructor(init?: string | Record<string, string> | [string, string][] | URLSearchParams);
    append(name: string, value: string): void;
    delete(name: string): void;
    get(name: string): string | null;
    getAll(name: string): string[];
    has(name: string): boolean;
    set(name: string, value: string): void;
    sort(): void;
    forEach(callback: (value: string, key: string) => void): void;
    toString(): string;
  }

  class TextEncoder {
    readonly encoding: string;
    encode(input?: string): Uint8Array;
  }

  class TextDecoder {
    constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
    readonly encoding: string;
    decode(input?: ArrayBuffer | ArrayBufferView): string;
  }

  class Blob {
    constructor(parts?: (string | ArrayBuffer | ArrayBufferView | Blob)[], options?: { type?: string });
    readonly size: number;
    readonly type: string;
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
    slice(start?: number, end?: number, contentType?: string): Blob;
  }

  class AbortController {
    readonly signal: AbortSignal;
    abort(reason?: any): void;
  }

  class AbortSignal {
    readonly aborted: boolean;
    readonly reason: any;
    throwIfAborted(): void;
    static timeout(milliseconds: number): AbortSignal;
    static abort(reason?: any): AbortSignal;
  }

  function atob(data: string): string;
  function btoa(data: string): string;

  const crypto: {
    randomUUID(): string;
    getRandomValues<T extends ArrayBufferView>(array: T): T;
  };
}

export {};
`;
