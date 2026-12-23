/**
 * Renames imported symbols in a thin 64-bit Mach-O, to names of the same length (mas-icu.ts).
 *
 * App Review refuses a binary that calls Apple's ICU (`libicucore`): its ICU functions are
 * non-public API. Bun links that library on macOS. `scripts/release/mas-icu.ts` gives the store build its
 * own ICU under new names, and this module points Bun's imports at them: `_ucal_open` becomes
 * `_mcal_open`, which the bundled library exports as an alias of ICU's `_ucal_open_78`.
 *
 * Only the names the binary's own tables point at change: the chained-fixups import table
 * (`LC_DYLD_CHAINED_FIXUPS`) and the undefined symbols of the symbol table (`LC_SYMTAB` with
 * `LC_DYSYMTAB`). A same-length name keeps every offset in `__LINKEDIT` valid, so nothing else
 * moves. The code signature is invalid afterwards; the caller re-signs.
 */

const MH_MAGIC_64 = 0xfeedfacf;
const LC_SYMTAB = 0x2;
const LC_DYSYMTAB = 0xb;
const LC_DYLD_CHAINED_FIXUPS = 0x80000034;

/** The bytes of each kind of chained import entry, by `imports_format`. */
const IMPORT_SIZE: Record<number, number> = { 1: 4, 2: 8, 3: 16 };

/**
 * The new name of an imported ICU symbol: its first letter after the `_` becomes `m`, so the
 * length stays the same. `_ucal_open` → `_mcal_open`, `_u_charType` → `_m_charType`.
 */
export function renamedIcuSymbol(name: string): string {
  if (!/^_u[A-Za-z0-9_]+$/.test(name)) throw new Error(`${name} is not an ICU C symbol`);
  return `_m${name.slice(2)}`;
}

/** The symbols an `nm -m -u` listing says come from Apple's ICU library, sorted and unique. */
export function systemIcuImports(nmOutput: string): string[] {
  const names = new Set<string>();
  for (const line of nmOutput.split('\n')) {
    const match = /\bexternal\s+(\S+)\s+\(from libicucore\)/.exec(line);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names].sort();
}

/**
 * The prefixes of ICU's C API. `u_` is ICU's own (`u_charType`); the rest name its services
 * (`ucal_` calendars, `ubrk_` break iterators, …). libuv's `uv_` and the like are not ICU.
 */
const ICU_PREFIXES = [
  'u_',
  'ubidi',
  'ubrk_',
  'ucal_',
  'ucase',
  'ucfpos_',
  'ucnv',
  'ucol_',
  'ucsdet_',
  'ucurr_',
  'udat_',
  'udatpg_',
  'udtitvfmt_',
  'uenum_',
  'ufieldpositer_',
  'ufmtval_',
  'uidna_',
  'uiter_',
  'uldn_',
  'ulistfmt_',
  'uloc_',
  'umsg_',
  'unorm',
  'unum_',
  'unumf_',
  'unumrf_',
  'unumsys_',
  'uplrules_',
  'uregex_',
  'ureldatefmt_',
  'ures_',
  'uscript_',
  'uset_',
  'uspoof_',
  'ustr',
  'utext_',
  'utrans_'
];

/**
 * The imports in `nm -u` output that keep an ICU function's plain name (`_ucal_open`). App
 * Review's check reads names, so none may be left. ICU's versioned names (`_ucal_open_78`) and
 * the renamed ones (`_mcal_open`) pass.
 */
export function plainIcuImports(nmOutput: string): string[] {
  return nmOutput
    .split('\n')
    .map(
      (line) =>
        line
          .trim()
          .split(/\s+/)
          .find((word) => word.startsWith('_')) ?? ''
    )
    .filter(
      (name) => ICU_PREFIXES.some((prefix) => name.startsWith(`_${prefix}`)) && !/_\d+$/.test(name)
    );
}

/** What `renameImports` changed: the names found in each table. */
export interface RenameResult {
  fixups: number;
  symtab: number;
}

function cString(bytes: Uint8Array, at: number): string {
  let end = at;
  while (bytes[end] !== 0) end += 1;
  return new TextDecoder('latin1').decode(bytes.subarray(at, end));
}

function write(bytes: Uint8Array, at: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
}

/**
 * Renames the imports in `bytes`, in place. Every key of `names` must be an import in the
 * chained-fixups table, or it throws before writing anything there.
 */
export function renameImports(bytes: Uint8Array, names: ReadonlyMap<string, string>): RenameResult {
  for (const [from, to] of names) {
    if (from.length !== to.length) throw new Error(`${from} → ${to} changes the length`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MH_MAGIC_64) {
    throw new Error('Not a thin 64-bit Mach-O. Take one slice with `lipo -thin` first.');
  }
  const ncmds = view.getUint32(16, true);
  let symtab: { symoff: number; stroff: number } | null = null;
  let undefinedRange: { first: number; count: number } | null = null;
  let fixups: number | null = null;
  let at = 32;
  for (let i = 0; i < ncmds; i += 1) {
    const cmd = view.getUint32(at, true);
    const size = view.getUint32(at + 4, true);
    if (cmd === LC_SYMTAB) {
      symtab = { symoff: view.getUint32(at + 8, true), stroff: view.getUint32(at + 16, true) };
    } else if (cmd === LC_DYSYMTAB) {
      undefinedRange = {
        first: view.getUint32(at + 24, true),
        count: view.getUint32(at + 28, true)
      };
    } else if (cmd === LC_DYLD_CHAINED_FIXUPS) {
      fixups = view.getUint32(at + 8, true);
    }
    at += size;
  }
  if (fixups === null) throw new Error('The binary has no LC_DYLD_CHAINED_FIXUPS.');

  // dyld_chained_fixups_header: version, starts, imports, symbols, imports_count, format, symbols_format.
  const importsOffset = view.getUint32(fixups + 8, true);
  const symbolsOffset = view.getUint32(fixups + 12, true);
  const importsCount = view.getUint32(fixups + 16, true);
  const importsFormat = view.getUint32(fixups + 20, true);
  if (view.getUint32(fixups + 24, true) !== 0) {
    throw new Error('The import names are compressed, which this does not read.');
  }
  const entrySize = IMPORT_SIZE[importsFormat];
  if (!entrySize) throw new Error(`Unknown chained import format ${importsFormat}.`);

  const fixupHits: number[] = [];
  const found = new Set<string>();
  for (let i = 0; i < importsCount; i += 1) {
    const entry = fixups + importsOffset + i * entrySize;
    // DYLD_CHAINED_IMPORT: name_offset is the top 23 bits; _ADDEND: the same; _ADDEND64: bits 32-63.
    const nameOffset =
      importsFormat === 3 ? view.getUint32(entry + 4, true) : view.getUint32(entry, true) >>> 9;
    const where = fixups + symbolsOffset + nameOffset;
    const name = cString(bytes, where);
    if (names.has(name)) {
      fixupHits.push(where);
      found.add(name);
    }
  }
  const missing = [...names.keys()].filter((name) => !found.has(name));
  if (missing.length > 0) {
    throw new Error(`Not in the import table: ${missing.slice(0, 10).join(', ')}`);
  }
  for (const where of fixupHits) {
    const name = cString(bytes, where);
    write(bytes, where, names.get(name) as string);
  }

  let symtabHits = 0;
  if (symtab && undefinedRange) {
    for (let i = undefinedRange.first; i < undefinedRange.first + undefinedRange.count; i += 1) {
      const where = symtab.stroff + view.getUint32(symtab.symoff + i * 16, true);
      const to = names.get(cString(bytes, where));
      if (to) {
        write(bytes, where, to);
        symtabHits += 1;
      }
    }
  }
  return { fixups: fixupHits.length, symtab: symtabHits };
}
