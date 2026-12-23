import { base, en, Faker, faker } from '@faker-js/faker';
import { ObjectId } from 'mongodb';

/**
 * Seeded demo data, so every run on every machine produces the same documents. Importing this
 * module replaces `Math.random`, so no call site can break the seed; only build scripts import it.
 * The stream also depends on a fixed seeding order and on no driver retry.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_SEED = 42;

faker.seed(DEMO_SEED);
Math.random = mulberry32(DEMO_SEED);

/**
 * Demo ObjectIds from a fixed timestamp and a counter, so a document can be named across seedings.
 * `ID_PREFIX` is the timestamp and 5 machine bytes, as 18 hex.
 */
const ID_PREFIX = '685000004d6f6e6768';
let idCounter = 0;

export function objectId() {
  idCounter += 1;
  return new ObjectId(ID_PREFIX + idCounter.toString(16).padStart(6, '0'));
}

/**
 * The reference for faker's `past` and `recent`, which otherwise read `Date.now()`. Move it forward
 * when the data looks old; `seed-demo.ts` warns past 180 days.
 */
export const DEMO_REF_DATE = new Date('2026-09-01T00:00:00.000Z');

/** The demo "now", as a copy so a caller cannot mutate the constant. */
export function now(): Date {
  return new Date(DEMO_REF_DATE);
}

/** Stamp a deterministic `_id` at the insert boundary on documents without one. */
export function withIds<T extends Record<string, unknown>>(docs: T[]): T[] {
  return docs.map((doc) => (doc['_id'] === undefined ? { _id: objectId(), ...doc } : doc));
}

export function pastDate(years = 3) {
  return faker.date.past({ years, refDate: DEMO_REF_DATE });
}

export function recentDate() {
  return faker.date.recent({ days: 30, refDate: DEMO_REF_DATE });
}

export function pick<T>(arr: T[]): T {
  const value = arr[Math.floor(Math.random() * arr.length)];
  // This seeds a database: a silently-undefined pick lands in a document rather than failing.
  if (value === undefined) throw new Error('pick() called on an empty array');
  return value;
}

/** Fisher-Yates: a random comparator in `sort` is biased and engine-dependent. */
export function pickN<T>(arr: T[], n: number): T[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = shuffled[i] as T;
    const b = shuffled[j] as T;
    shuffled[i] = b;
    shuffled[j] = a;
  }
  return shuffled.slice(0, n);
}

export function between(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function money(min: number, max: number) {
  return Math.round((Math.random() * (max - min) + min) * 100) / 100;
}

/**
 * Independent streams for one database, so it can change without moving any other document.
 * `idPrefix` is 18 hex characters, unique per database.
 */
export function createDemoRandom(seed: number, idPrefix: string) {
  if (!/^[0-9a-f]{18}$/.test(idPrefix)) throw new Error(`idPrefix must be 18 hex characters`);
  const random = mulberry32(seed);
  const fake = new Faker({ locale: [en, base] });
  fake.seed(seed);
  let counter = 0;

  const pick = <T>(arr: T[]): T => {
    const value = arr[Math.floor(random() * arr.length)];
    if (value === undefined) throw new Error('pick() called on an empty array');
    return value;
  };

  return {
    random,
    faker: fake,
    pick,
    objectId: () => {
      counter += 1;
      return new ObjectId(idPrefix + counter.toString(16).padStart(6, '0'));
    },
    between: (min: number, max: number) => Math.floor(random() * (max - min + 1)) + min,
    money: (min: number, max: number) => Math.round((random() * (max - min) + min) * 100) / 100,
    chance: (p: number) => random() < p
  };
}

export type DemoRandom = ReturnType<typeof createDemoRandom>;
