import { describe, expect, it } from 'bun:test';
import { USER_SCRIPT_CHECKS, userScriptFailures } from '../../lib/smokeUserScript';
import { trimFlags } from '../build-server';

describe('trimFlags', () => {
  it('trims by default and never reads a bunfig.toml', () => {
    expect(trimFlags(['bun', 'build-server.ts', 'win-x64'])).toEqual([
      '--trim',
      '--no-compile-autoload-bunfig',
      '--no-compile-autoload-dotenv'
    ]);
  });

  it('keeps the whole runtime with --no-trim, and still reads no bunfig.toml', () => {
    expect(trimFlags(['bun', 'build-server.ts', '--no-trim'])).toEqual([
      '--no-compile-autoload-bunfig',
      '--no-compile-autoload-dotenv'
    ]);
  });
});

/** The answer the packaged sidecar gave on Windows, Bun 1.5.0. */
const GOOD = {
  monthDe: 'Januar',
  weekdayUk: 'понеділок',
  yenJa: '￥1,234,568',
  orderDe: 'a,ä,o,z',
  orderSv: 'a,o,z,ä',
  wordsJa: 5,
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

describe('userScriptFailures', () => {
  it('passes the answer of a sidecar that kept every API and locale', () => {
    expect(userScriptFailures(GOOD)).toEqual([]);
    expect(Object.keys(GOOD)).toHaveLength(USER_SCRIPT_CHECKS);
  });

  it('names a check that threw', () => {
    const failures = userScriptFailures({
      ...GOOD,
      wasm: 'THROW ERR_FEATURE_REMOVED Error: WebAssembly was removed'
    });
    expect(failures).toEqual(['wasm: "THROW ERR_FEATURE_REMOVED Error: WebAssembly was removed"']);
  });

  it("names a script that ran in the sidecar's own thread", () => {
    expect(userScriptFailures({ ...GOOD, inWorker: false })).toEqual(['inWorker: false']);
  });

  it('names locale data that fell back to English', () => {
    const failures = userScriptFailures({ ...GOOD, monthDe: 'January', orderSv: 'a,ä,o,z' });
    expect(failures).toEqual(['monthDe: "January"', 'orderSv: "a,ä,o,z"']);
  });

  it('names a word break without its dictionary, and a missing check', () => {
    const { sha256: _, ...rest } = GOOD;
    expect(userScriptFailures({ ...rest, wordsJa: 1 })).toEqual([
      'wordsJa: 1',
      'sha256: undefined'
    ]);
  });

  it('refuses an answer that is not an object', () => {
    expect(userScriptFailures(null)).toEqual(['the script answered null, not an object']);
  });
});
