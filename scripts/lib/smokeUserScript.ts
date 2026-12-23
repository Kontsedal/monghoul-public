/**
 * The user-script stage of `smoke-packaged.ts`: one MongoDB script that names what a query can
 * reach, run in the packaged sidecar's sandbox, and the answers it must give.
 *
 * `--trim` keeps only the Bun and Node.js APIs the compiler sees the app call. A query runs in a
 * `node:vm` context, so the compiler cannot see the code a user writes. `Intl` and its locale data
 * stay only while the app's own code names them. Each check here is one thing a user's script may
 * use: locale data for formats, collation and word breaks, a text decoder for a legacy encoding,
 * Web Crypto, WebAssembly, code from a string, and the libraries the sandbox injects.
 *
 * The expected values hold on Bun's own ICU, on Apple's ICU and on the ICU of the Mac App Store
 * build, so they name a month or an order, not a whole formatted date.
 *
 * `inWorker` proves the script ran in its own worker: a shell global's `Function` belongs to the
 * realm that loaded the shell globals, and there `Bun.isMainThread` is false.
 */

/** A script that returns one answer for each check. A check that throws answers `THROW …`. */
export const USER_SCRIPT = `
const d = new Date(Date.UTC(2024, 0, 15, 13, 5, 9));
const out = {};
const t = (k, f) => { try { out[k] = f(); } catch (e) { out[k] = 'THROW ' + (e && e.code ? e.code + ' ' : '') + e; } };
t('monthDe', () => new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', month: 'long' }).format(d));
t('weekdayUk', () => d.toLocaleDateString('uk-UA', { timeZone: 'UTC', weekday: 'long' }));
t('yenJa', () => new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' }).format(1234567.89));
t('orderDe', () => ['z', 'ä', 'a', 'o'].sort(new Intl.Collator('de').compare).join(','));
t('orderSv', () => ['z', 'ä', 'a', 'o'].sort(new Intl.Collator('sv').compare).join(','));
t('wordsJa', () => [...new Intl.Segmenter('ja', { granularity: 'word' }).segment('今日は良い天気です')].length);
t('pluralAr', () => [0, 1, 2, 3, 11, 100].map((n) => new Intl.PluralRules('ar').select(n)).join(','));
t('cp1251', () => new TextDecoder('windows-1251').decode(new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2])));
t('cyrillic', () => /^\\p{Script=Cyrillic}+$/u.test('Привіт'));
t('wasm', () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
t('fromString', () => new Function('a', 'b', 'return a + b')(2, 3));
t('luxonDe', () => luxon.DateTime.fromISO('2024-01-15T13:05:09Z', { zone: 'utc' }).setLocale('de').toFormat('LLLL'));
t('zod', () => z.object({ n: z.number().int() }).safeParse({ n: 2 }).success);
t('decimal', () => NumberDecimal('1.10').toString());
t('inWorker', () => ObjectId.isValid.constructor('return Bun.isMainThread')() === false);
try {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('abc')));
  out.sha256 = Array.from(bytes.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
} catch (e) { out.sha256 = 'THROW ' + e; }
return out;
`;

/** Each check's expected answer: a value, or a test of the value. */
const EXPECTED: Record<string, string | number | boolean | ((value: unknown) => boolean)> = {
  monthDe: 'Januar',
  weekdayUk: 'понеділок',
  yenJa: (value) => typeof value === 'string' && value.includes('1,234,568'),
  orderDe: 'a,ä,o,z',
  orderSv: 'a,o,z,ä',
  wordsJa: (value) => typeof value === 'number' && value >= 3,
  pluralAr: 'zero,one,two,few,many,other',
  cp1251: 'Привіт',
  cyrillic: true,
  wasm: true,
  fromString: 5,
  luxonDe: 'Januar',
  zod: true,
  decimal: '1.10',
  inWorker: true,
  sha256: 'ba7816bf'
};

/** The checks the answer fails, each as `name: what came back`, in the order above. Pure. */
export function userScriptFailures(answer: unknown): string[] {
  if (typeof answer !== 'object' || answer === null) {
    return [`the script answered ${JSON.stringify(answer)}, not an object`];
  }
  const values = answer as Record<string, unknown>;
  const failures: string[] = [];
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const value = values[name];
    const ok = typeof expected === 'function' ? expected(value) : value === expected;
    if (!ok) failures.push(`${name}: ${JSON.stringify(value)}`);
  }
  return failures;
}

/** A script that never yields: only stopping its worker ends it. */
export const SPINNING_SCRIPT = 'while (true) {}';

/**
 * A script that returns a cursor whose `map` never returns. The map runs in the worker after the
 * script ended, while the sidecar reads the cursor. `admin.system.version` holds a document on
 * every server.
 */
export const SPINNING_MAP_SCRIPT =
  "db.getSiblingDB('admin').getCollection('system.version').find().map(() => { while (true) {} })";

/** How many checks the script makes. */
export const USER_SCRIPT_CHECKS = Object.keys(EXPECTED).length;
