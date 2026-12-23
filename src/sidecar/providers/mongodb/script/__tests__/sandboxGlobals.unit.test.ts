import { describe, expect, it } from 'bun:test';
import {
  Binary,
  Code as BsonCode,
  DBRef as BsonDBRef,
  Decimal128 as BsonDecimal128,
  Double as BsonDouble,
  Int32 as BsonInt32,
  Long as BsonLong,
  MaxKey as BsonMaxKey,
  MinKey as BsonMinKey,
  Timestamp as BsonTimestamp,
  UUID as BsonUUID,
  ObjectId
} from '@sidecar/providers/mongodb/client/bson';
import {
  createSandboxTimers,
  getShellGlobals
} from '@sidecar/providers/mongodb/script/sandboxGlobals';

type Shell = {
  ObjectId: (id?: string | number | ObjectId) => ObjectId;
  id: (value?: string | number | ObjectId) => ObjectId;
  ISODate: (dateString?: string) => Date;
  NumberLong: (value: number | string) => BsonLong;
  NumberInt: (value: number | string) => BsonInt32;
  NumberDecimal: (value: number | string) => BsonDecimal128;
  Long: (value: number | string) => BsonLong;
  Int32: (value: number | string) => BsonInt32;
  Double: (value: number | string) => BsonDouble;
  Decimal128: (value: number | string) => BsonDecimal128;
  BinData: (subType: number, base64: string) => Binary;
  UUID: (input?: string) => BsonUUID;
  Timestamp: (t?: number | { t: number; i: number }, i?: number) => BsonTimestamp;
  MinKey: () => BsonMinKey;
  MaxKey: () => BsonMaxKey;
  DBRef: (collection: string, oid: ObjectId, db?: string) => BsonDBRef;
  Code: (code: string, scope?: Record<string, unknown>) => BsonCode;
  print: (...args: unknown[]) => void;
  printjson: (obj: unknown) => void;
  tojson: (obj: unknown, indent?: string | number) => string;
  sleep: (ms: number) => Promise<void>;
  Date: typeof Date;
};

const globals = getShellGlobals() as unknown as Shell;

describe('getShellGlobals — BSON shell constructors', () => {
  it('BinData wraps Binary with shell-style (subType, base64) argument order', () => {
    const bin = globals.BinData(4, 'AAECAw==');
    expect(bin).toBeInstanceOf(Binary);
    expect(bin.sub_type).toBe(4);
    expect(Buffer.from(bin.buffer).toString('base64')).toBe('AAECAw==');
  });

  it('UUID produces a BSON UUID from a hex string', () => {
    const u = globals.UUID('550e8400-e29b-41d4-a716-446655440000');
    expect(u).toBeInstanceOf(BsonUUID);
    expect(u.toHexString(true)).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('UUID() with no args returns a random UUID', () => {
    const u = globals.UUID();
    expect(u).toBeInstanceOf(BsonUUID);
    expect(u.toString()).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('Timestamp(t, i) returns a BSON Timestamp with the given time and ordinal', () => {
    const ts = globals.Timestamp(1700000000, 7);
    expect(ts).toBeInstanceOf(BsonTimestamp);
    expect(ts.t).toBe(1700000000);
    expect(ts.i).toBe(7);
  });

  it('Timestamp({t, i}) accepts an object form', () => {
    const ts = globals.Timestamp({ t: 42, i: 2 });
    expect(ts.t).toBe(42);
    expect(ts.i).toBe(2);
  });

  it('Timestamp() defaults both fields to 0', () => {
    const ts = globals.Timestamp();
    expect(ts.t).toBe(0);
    expect(ts.i).toBe(0);
  });

  it('MinKey and MaxKey return proper BSON instances', () => {
    expect(globals.MinKey()).toBeInstanceOf(BsonMinKey);
    expect(globals.MaxKey()).toBeInstanceOf(BsonMaxKey);
  });

  // `documentCodegen` emits `Code("…")` for a stored function, so a generated insert or
  // update carrying one needs this global to run at all.
  it('Code wraps a function body, with and without a scope', () => {
    const fn = globals.Code('function () { return 1; }');
    expect(fn).toBeInstanceOf(BsonCode);
    expect(fn.code).toBe('function () { return 1; }');
    expect(globals.Code('function () { return x; }', { x: 1 }).scope).toEqual({ x: 1 });
  });

  it('DBRef wraps collection/oid/db arguments', () => {
    const oid = new ObjectId();
    const ref = globals.DBRef('users', oid, 'mydb');
    expect(ref).toBeInstanceOf(BsonDBRef);
    expect(ref.collection).toBe('users');
    expect(ref.oid.equals(oid)).toBe(true);
    expect(ref.db).toBe('mydb');
  });
});

describe('getShellGlobals — print / sleep helpers', () => {
  it('tojson produces JSON with optional indent', () => {
    expect(globals.tojson({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
    expect(globals.tojson({ a: 1 }, 2)).toBe('{\n  "a": 1\n}');
  });

  it('toEJSON round-trips BSON types that JSON.stringify would flatten', () => {
    const toEJSON = globals.tojson as unknown as (
      obj: unknown,
      options?: { relaxed?: boolean; indent?: number | string }
    ) => string;
    const g = getShellGlobals() as unknown as {
      toEJSON: (obj: unknown, o?: { relaxed?: boolean; indent?: number | string }) => string;
    };
    const oid = new ObjectId();
    const ejson = g.toEJSON({ _id: oid, at: new Date(0) });
    expect(ejson).toContain('$oid');
    expect(ejson).toContain(oid.toHexString());
    expect(ejson).toContain('$date');
    const pretty = g.toEJSON({ a: 1 }, { indent: 2 });
    expect(pretty).toContain('\n  ');
    // parameter proves toEJSON is wired; unused reference keeps the cast honest
    expect(typeof toEJSON).toBe('function');
  });

  it('sleep resolves after roughly the requested delay', async () => {
    const start = Date.now();
    await globals.sleep(25);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(20);
  });
});

describe('getShellGlobals — numeric constructors return real BSON', () => {
  it('NumberLong / Long build a BSON Long', () => {
    expect(globals.NumberLong('123')).toBeInstanceOf(BsonLong);
    expect(globals.NumberLong('123').toString()).toBe('123');
    expect(globals.Long('456').toString()).toBe('456');
    expect(globals.NumberLong(7).toString()).toBe('7');
  });

  it('NumberDecimal / Decimal128 build a BSON Decimal128, and Double a BSON Double', () => {
    expect(globals.NumberDecimal('3.14')).toBeInstanceOf(BsonDecimal128);
    expect(globals.NumberDecimal('3.14').toString()).toBe('3.14');
    expect(globals.Decimal128('2.71').toString()).toBe('2.71');
    expect(globals.Double(1.5)).toBeInstanceOf(BsonDouble);
    expect(globals.Double(1.5).valueOf()).toBe(1.5);
  });

  /**
   * These two pin a data-corruption bug: the constructors were once `parseInt` / `parseFloat`, and
   * `documentCodegen` emits exactly these calls when the user saves an edited document, so the loss
   * below would be written back to their collection. Values like 123 or 3.14 fit in a double and
   * hide it, which is why the magnitudes these types EXIST for are asserted here.
   */
  it('keeps a Long past 2^53 exact, including Long.MAX_VALUE', () => {
    expect(globals.Long('9007199254740993').toString()).toBe('9007199254740993');
    expect(globals.NumberLong('9223372036854775807').toString()).toBe('9223372036854775807');
  });

  it('keeps a Decimal128 exact, trailing zero and all', () => {
    // 1.10 as a decimal is not 1.1 as a binary double, and the decimal keeps its scale.
    expect(globals.Decimal128('1.10').toString()).toBe('1.10');
    expect(globals.NumberDecimal('0.1').toString()).toBe('0.1');
  });

  it('NumberInt / Int32 build a BSON Int32, truncating a fractional number', () => {
    expect(globals.NumberInt(5.7)).toBeInstanceOf(BsonInt32);
    expect(globals.NumberInt(5.7).valueOf()).toBe(5);
    expect(globals.Int32('42').valueOf()).toBe(42);
  });

  /**
   * The BSON constructors themselves mostly do NOT validate: `Long.fromString('abc')` answers
   * `Long(0)` and wraps silently past 2^63, and `new Int32('abc')` answers `Int32(0)`. A generated
   * write must not turn a typo into a zero in the user's collection, so the globals check first.
   * This is the only place that check happens, so these cases cover every typed cell edit.
   */
  it('rejects text that is not a number rather than writing a silent zero', () => {
    expect(() => globals.Long('abc')).toThrow(/not a valid 64-bit integer/);
    expect(() => globals.NumberLong('12.5')).toThrow(/not a valid 64-bit integer/);
    expect(() => globals.Int32('abc')).toThrow(/not a valid 32-bit integer/);
    expect(() => globals.Double('abc')).toThrow(/not a valid number/);
    expect(() => globals.Decimal128('abc')).toThrow(/not a valid Decimal128/);
  });

  it('rejects a value the type cannot hold rather than wrapping around', () => {
    // One past Long.MAX_VALUE — `Long.fromString` would answer -9223372036854775808.
    expect(() => globals.NumberLong('9223372036854775808')).toThrow(/out of the 64-bit/);
    expect(() => globals.Int32(2147483648)).toThrow(/out of the 32-bit/);
  });

  it('accepts the spellings a document round-trip produces', () => {
    // documentCodegen emits `Long("-007")`-shaped text for whatever the server sent back.
    expect(globals.Long('-007').toString()).toBe('-7');
    expect(globals.Long(' 42 ').toString()).toBe('42');
    expect(globals.NumberLong('-0').toString()).toBe('0');
  });
});

describe('getShellGlobals — web APIs', () => {
  it('exposes URL / URLSearchParams that Bun vm.createContext omits', () => {
    const g = getShellGlobals() as Record<string, unknown>;
    expect(typeof g['URL']).toBe('function');
    expect(typeof g['URLSearchParams']).toBe('function');
    const u = new (g['URL'] as typeof URL)('https://example.com/p?x=1');
    expect(u.hostname).toBe('example.com');
    expect(u.searchParams.get('x')).toBe('1');
  });

  it('exposes text encoding and base64 helpers', () => {
    const g = getShellGlobals() as Record<string, unknown>;
    const enc = new (g['TextEncoder'] as typeof TextEncoder)();
    const dec = new (g['TextDecoder'] as typeof TextDecoder)();
    expect(dec.decode(enc.encode('hi'))).toBe('hi');
    expect((g['btoa'] as typeof btoa)('hi')).toBe('aGk=');
    expect((g['atob'] as typeof atob)('aGk=')).toBe('hi');
  });

  it('exposes crypto, Blob, and fetch', () => {
    const g = getShellGlobals() as Record<string, unknown>;
    expect(typeof g['crypto']).toBe('object');
    expect(typeof g['Blob']).toBe('function');
    expect(typeof g['fetch']).toBe('function');
  });

  it('exposes AbortController and AbortSignal so user scripts can cancel', () => {
    const g = getShellGlobals() as Record<string, unknown>;
    const Ctrl = g['AbortController'] as typeof AbortController;
    const Sig = g['AbortSignal'] as typeof AbortSignal;
    expect(typeof Ctrl).toBe('function');
    expect(typeof Sig).toBe('function');
    const c = new Ctrl();
    expect(c.signal.aborted).toBe(false);
    c.abort(new Error('user-cancelled'));
    expect(c.signal.aborted).toBe(true);
  });
});

describe('query sandbox extras (z + BSON)', () => {
  // `z` and `BSON` are not in `getShellGlobals()`: the sandbox builder imports them directly, to
  // avoid pulling zod and mongodb into the shared util module. These tests exercise them through a
  // vm context the same way the service does.
  it('zod validates and parses inside a vm sandbox', async () => {
    const vm = await import('node:vm');
    const { z } = await import('zod');
    const ctx = vm.createContext({ z });
    const result = new vm.Script(
      '(() => { const S = z.object({ name: z.string(), age: z.number() }); return S.parse({ name: "Ada", age: 37 }); })()'
    ).runInContext(ctx);
    expect(result).toEqual({ name: 'Ada', age: 37 });
  });

  it('BSON.EJSON + calculateObjectSize work inside a vm sandbox', async () => {
    const vm = await import('node:vm');
    const { BSON } = await import('mongodb');
    const ctx = vm.createContext({ BSON });
    const ejson = new vm.Script(
      '(() => BSON.EJSON.stringify({ a: 1, b: new Date(0) }))()'
    ).runInContext(ctx);
    expect(ejson).toBe('{"a":1,"b":{"$date":"1970-01-01T00:00:00Z"}}');
    const size = new vm.Script('BSON.calculateObjectSize({ a: 1 })').runInContext(ctx);
    expect(size).toBeGreaterThan(0);
  });
});

describe('getShellGlobals — ObjectId / ISODate', () => {
  it('ObjectId works with and without `new`', () => {
    const a = globals.ObjectId();
    const b = new (globals.ObjectId as unknown as new () => ObjectId)();
    expect(a).toBeInstanceOf(ObjectId);
    expect(b).toBeInstanceOf(ObjectId);
  });

  it('id() is a shorthand for ObjectId()', () => {
    expect(globals.id()).toBeInstanceOf(ObjectId);
  });

  it('ISODate parses a date string', () => {
    const d = globals.ISODate('2024-01-02T00:00:00Z');
    expect(d).toBeInstanceOf(Date);
    expect(d.toISOString()).toBe('2024-01-02T00:00:00.000Z');
  });
});

describe('createSandboxTimers', () => {
  type Timers = {
    setTimeout: (fn: () => void, ms?: number) => unknown;
    clearTimeout: (id: unknown) => void;
    setInterval: (fn: () => void, ms?: number) => unknown;
    clearInterval: (id: unknown) => void;
  };

  it('provides all four globals Monaco advertises', () => {
    const { globals, dispose } = createSandboxTimers();
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
      expect(typeof globals[name]).toBe('function');
    }
    dispose();
  });

  it('clearTimeout cancels a pending timeout', async () => {
    const { globals, dispose } = createSandboxTimers();
    const t = globals as unknown as Timers;
    let fired = false;
    const id = t.setTimeout(() => {
      fired = true;
    }, 1);
    t.clearTimeout(id);
    await Bun.sleep(10);
    expect(fired).toBe(false);
    dispose();
  });

  it('dispose stops an interval the script never cleared', async () => {
    const { globals, dispose } = createSandboxTimers();
    const t = globals as unknown as Timers;
    let ticks = 0;
    t.setInterval(() => {
      ticks++;
    }, 1);
    await Bun.sleep(15);
    dispose();
    const afterDispose = ticks;
    expect(afterDispose).toBeGreaterThan(0);
    await Bun.sleep(15);
    expect(ticks).toBe(afterDispose);
  });

  it('dispose stops a timeout that has not fired yet', async () => {
    const { globals, dispose } = createSandboxTimers();
    const t = globals as unknown as Timers;
    let fired = false;
    t.setTimeout(() => {
      fired = true;
    }, 20);
    dispose();
    await Bun.sleep(40);
    expect(fired).toBe(false);
  });
});
