/**
 * Sandbox globals for query execution: shell constructors that work with and without `new`, and
 * helpers such as `id()` and `print()`. The editor's type declarations mirror this.
 */

import { sleep } from '../../../platform/abort';
import type { ObjectIdLike } from '../client/bson';
import {
  Binary,
  BSON,
  Code as BsonCode,
  DBRef as BsonDBRef,
  type Decimal128 as BsonDecimal128,
  type Double as BsonDouble,
  type Int32 as BsonInt32,
  type Long as BsonLong,
  MaxKey as BsonMaxKey,
  MinKey as BsonMinKey,
  Timestamp as BsonTimestamp,
  UUID as BsonUUID,
  ObjectId
} from '../client/bson';
import { isBsonValue } from '../client/bsonTagKey';
import { toDecimal128, toDouble, toInt32, toLong } from './bsonNumerics';

/** `dayjs` with the plugins the editor's types declare. It is a singleton, so it is set up once. */
function dayjsWithPlugins(): unknown {
  const dayjs = require('dayjs');
  for (const plugin of [
    require('dayjs/plugin/utc'),
    require('dayjs/plugin/timezone'),
    require('dayjs/plugin/relativeTime'),
    require('dayjs/plugin/duration'),
    require('dayjs/plugin/isBetween'),
    require('dayjs/plugin/isSameOrBefore'),
    require('dayjs/plugin/isSameOrAfter'),
    require('dayjs/plugin/weekOfYear')
  ]) {
    dayjs.extend(plugin.default ?? plugin);
  }
  return dayjs.default ?? dayjs;
}

/** No `number`: bson throws on it. `ObjectId.createFromTime(seconds)` makes an id from a time. */
type ObjectIdInput = string | ObjectId | ObjectIdLike | Uint8Array;

/** Works with and without `new`, as in the shell. */
function FlexibleObjectId(id?: ObjectIdInput): ObjectId {
  return new ObjectId(id);
}

FlexibleObjectId.isValid = ObjectId.isValid.bind(ObjectId);
FlexibleObjectId.createFromTime = ObjectId.createFromTime.bind(ObjectId);
FlexibleObjectId.createFromHexString = ObjectId.createFromHexString.bind(ObjectId);

Object.setPrototypeOf(FlexibleObjectId.prototype, ObjectId.prototype);

function id(value?: ObjectIdInput): ObjectId {
  return new ObjectId(value);
}

/** ISODate shell compat — works with and without `new`. */
function ISODate(dateString?: string): Date {
  return dateString ? new Date(dateString) : new Date();
}

/*
 * The numeric constructors return real BSON instances, as mongosh does: `documentCodegen` emits
 * them on save, and plain numbers would turn every Long and Decimal128 into a double.
 */

/** NumberLong shell compat — a BSON 64-bit integer. */
function NumberLong(value: number | string): BsonLong {
  return toLong('NumberLong', value);
}

/** NumberInt shell compat — a BSON 32-bit integer. */
function NumberInt(value: number | string): BsonInt32 {
  return toInt32('NumberInt', value);
}

/** NumberDecimal shell compat — a BSON 128-bit decimal. */
function NumberDecimal(value: number | string): BsonDecimal128 {
  return toDecimal128('NumberDecimal', value);
}

/** Aliases used by documentCodegen — the BSON class names, same constructors. */
function Long(value: number | string): BsonLong {
  return toLong('Long', value);
}
function Int32(value: number | string): BsonInt32 {
  return toInt32('Int32', value);
}
function Double(value: number | string): BsonDouble {
  return toDouble('Double', value);
}
function Decimal128(value: number | string): BsonDecimal128 {
  return toDecimal128('Decimal128', value);
}

/** The shell's `BinData(subType, base64)`, subtype first unlike `new Binary`. */
function BinData(subType: number, base64: string): Binary {
  return new Binary(Buffer.from(base64, 'base64'), subType);
}

/** UUID(str?) — works with and without `new`. */
function UUID(input?: string): BsonUUID {
  return new BsonUUID(input);
}
Object.setPrototypeOf(UUID.prototype, BsonUUID.prototype);

/** `Timestamp(t, i)`: seconds since epoch and ordinal, or one `{ t, i }`. */
function Timestamp(t?: number | { t: number; i: number }, i?: number): BsonTimestamp {
  if (t === undefined) return new BsonTimestamp({ t: 0, i: 0 });
  if (typeof t === 'object') return new BsonTimestamp(t);
  return new BsonTimestamp({ t, i: i ?? 0 });
}

/** MinKey() / MaxKey() shell constructors. */
function MinKey(): BsonMinKey {
  return new BsonMinKey();
}
function MaxKey(): BsonMaxKey {
  return new BsonMaxKey();
}

/** `Code(source, scope?)`: `documentCodegen` emits it for a `$code` field. */
function Code(code: string, scope?: Record<string, unknown>): BsonCode {
  return new BsonCode(code, scope);
}

/** DBRef(collection, oid, db?) shell constructor. */
function DBRef(collection: string, oid: ObjectId, db?: string): BsonDBRef {
  return new BsonDBRef(collection, oid, db);
}

/**
 * `value instanceof <shell constructor>` answers by the value's BSON type, as in the MongoDB
 * shell. Each shell constructor wraps a BSON class, so plain `instanceof` would be false for a value
 * the driver returned and for one the constructor made. Only a BSON value answers: a document with
 * a field named `_bsontype` is not one.
 */
function answerInstanceofByType(
  shellConstructor: object,
  isOne: (value: { _bsontype: string; sub_type?: unknown }) => boolean
): void {
  Object.defineProperty(shellConstructor, Symbol.hasInstance, {
    value: (value: unknown) => isBsonValue(value) && isOne(value)
  });
}

const BY_BSON_TYPE: Array<[object, string]> = [
  [FlexibleObjectId, 'ObjectId'],
  [NumberLong, 'Long'],
  [Long, 'Long'],
  [NumberInt, 'Int32'],
  [Int32, 'Int32'],
  [Double, 'Double'],
  [NumberDecimal, 'Decimal128'],
  [Decimal128, 'Decimal128'],
  [BinData, 'Binary'],
  [Timestamp, 'Timestamp'],
  [MinKey, 'MinKey'],
  [MaxKey, 'MaxKey'],
  [Code, 'Code'],
  [DBRef, 'DBRef']
];
for (const [shellConstructor, type] of BY_BSON_TYPE) {
  answerInstanceofByType(shellConstructor, (value) => value._bsontype === type);
}
/** A UUID is a binary of subtype 4. */
answerInstanceofByType(UUID, (value) => value._bsontype === 'Binary' && value.sub_type === 4);

/** Print helpers — analogs of the mongo shell `print*` / `tojson` family. */
function tojson(obj: unknown, indent?: string | number, _nolint?: boolean): string {
  return JSON.stringify(obj, null, indent);
}

/** Canonical Extended JSON, so BSON types survive a round trip. */
function toEJSON(
  obj: unknown,
  options?: {
    relaxed?: boolean;
    legacy?: boolean;
    useBigInt64?: boolean;
    indent?: number | string;
  }
): string {
  const { indent, ...ejsonOptions } = options ?? {};
  return BSON.EJSON.stringify(obj, undefined, indent, ejsonOptions);
}

/**
 * The sandbox globals; callers add `db`, `setTimeout`, `faker` and the rest. Web APIs are passed
 * through because Bun's `vm.createContext` exposes only V8 intrinsics.
 */
export function getShellGlobals(): Record<string, unknown> {
  return {
    ObjectId: FlexibleObjectId,
    id,
    ISODate,
    NumberLong,
    NumberInt,
    NumberDecimal,
    // Aliases used by app-generated code (documentCodegen)
    Long,
    Int32,
    Double,
    Decimal128,
    // BSON shell constructors
    BinData,
    UUID,
    Timestamp,
    MinKey,
    MaxKey,
    DBRef,
    Code,
    // Print / shell helpers
    tojson,
    toEJSON,
    sleep,
    Date,
    // Web APIs Bun has but vm.createContext doesn't auto-inject
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    crypto,
    Blob,
    fetch,
    AbortController,
    AbortSignal
  };
}

/**
 * The four timer globals, tracked per execution: the editor offers all four, and an uncleared
 * interval would outlive its query. `dispose()` clears what is pending.
 */
export function createSandboxTimers(): {
  globals: Record<string, unknown>;
  dispose: () => void;
} {
  const timeouts = new Set<ReturnType<typeof setTimeout>>();
  const intervals = new Set<ReturnType<typeof setInterval>>();

  const globals = {
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id: ReturnType<typeof setTimeout> = setTimeout(
        (...inner: unknown[]) => {
          timeouts.delete(id);
          fn(...inner);
        },
        ms,
        ...args
      );
      timeouts.add(id);
      return id;
    },
    clearTimeout: (id: ReturnType<typeof setTimeout>) => {
      timeouts.delete(id);
      clearTimeout(id);
    },
    setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = setInterval(fn, ms, ...args);
      intervals.add(id);
      return id;
    },
    clearInterval: (id: ReturnType<typeof setInterval>) => {
      intervals.delete(id);
      clearInterval(id);
    }
  };

  return {
    globals,
    dispose: () => {
      for (const id of timeouts) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
      timeouts.clear();
      intervals.clear();
    }
  };
}

/**
 * Who asked: `'user'`, an assistant (`'mcp'`, code nobody read), or a tab's auto-run on open.
 * The last two lose the network globals.
 */
export type QueryOrigin = 'user' | 'mcp' | 'autoRun';

/**
 * The sandbox's only global route off the machine. The context is not a boundary: a host
 * function's `.constructor` is the host `Function`, so `faker.string.uuid.constructor('return
 * process')()` reaches the real `process` and `fetch`. Withdrawing `fetch` raises the cost only;
 * the approval policy is the boundary, and the real fix is a separate process.
 */
const NETWORK_GLOBALS = ['fetch'] as const;

/**
 * Names an action, not a setting. The test asserts its words, since only an assistant reads it.
 * `fetch` stays for a query the user runs, so `workspace_open` is the way through.
 */
const NETWORK_DENIED_MESSAGE =
  'Network access is not available to a query an AI assistant runs. ' +
  'Put it in a tab with workspace_open and ask the user to run it themselves — ' +
  'fetch is available to a query the user runs.';

/** A stub that throws, so an assistant does not read `ReferenceError` as a broken sidecar. */
function deniedFetch(): never {
  throw new Error(NETWORK_DENIED_MESSAGE);
}

/** The auto-run's refusal: the user can press Run to run the same query with network access. */
export const AUTO_RUN_NETWORK_DENIED_MESSAGE =
  'Network access is not available while a query runs on open. Press Run to run it with network access.';

function deniedFetchOnAutoRun(): never {
  throw new Error(AUTO_RUN_NETWORK_DENIED_MESSAGE);
}

/**
 * The libraries a script loads on its first use of the name, so a worker that never names them
 * starts without them: together they cost about 100 ms to load.
 */
const LAZY_LIBRARIES: Record<string, () => unknown> = {
  faker: () => require('@faker-js/faker').faker,
  luxon: () => require('luxon'),
  dayjs: dayjsWithPlugins,
  _: () => require('lodash'),
  _fp: () => require('lodash/fp'),
  z: () => require('zod').z
};

function defineLazyLibraries(sandbox: Record<string, unknown>): void {
  for (const [name, load] of Object.entries(LAZY_LIBRARIES)) {
    Object.defineProperty(sandbox, name, {
      enumerable: true,
      configurable: true,
      get() {
        const value = load();
        Object.defineProperty(sandbox, name, {
          value,
          enumerable: true,
          configurable: true,
          writable: true
        });
        return value;
      },
      set(value: unknown) {
        Object.defineProperty(sandbox, name, {
          value,
          enumerable: true,
          configurable: true,
          writable: true
        });
      }
    });
  }
}

/**
 * The global object a query runs against, built in one place because it is security-relevant: the
 * query kernel and the stream export must not drift. The `db` proxy, signal and log sink vary.
 */
export function buildQuerySandbox(params: {
  /** The proxied `Db` — never the driver's, see `dbProxy.ts`. */
  db: unknown;
  /** `createSandboxTimers().globals`, so the caller keeps the matching `dispose`. */
  timerGlobals: Record<string, unknown>;
  /** Exposed to the script as `abortSignal`, and already injected into every driver call. */
  abortSignal: AbortSignal;
  /** `createLogCapture(logs)` — the console/print capture bound to this run's log array. */
  logCapture: Record<string, unknown>;
  /** Omitted means `'user'`. `'mcp'` withdraws `NETWORK_GLOBALS`, which raises the cost only. */
  origin?: QueryOrigin;
}): Record<string, unknown> {
  const sandbox: Record<string, unknown> = {
    db: params.db,
    ...getShellGlobals(),
    ...params.timerGlobals,
    abortSignal: params.abortSignal,
    BSON,
    ...params.logCapture
  };
  defineLazyLibraries(sandbox);

  if (params.origin === 'mcp') {
    for (const name of NETWORK_GLOBALS) sandbox[name] = deniedFetch;
  } else if (params.origin === 'autoRun') {
    for (const name of NETWORK_GLOBALS) sandbox[name] = deniedFetchOnAutoRun;
  }

  return sandbox;
}
