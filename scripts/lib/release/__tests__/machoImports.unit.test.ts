import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  plainIcuImports,
  renamedIcuSymbol,
  renameImports,
  systemIcuImports
} from '../machoImports';

/**
 * The import renaming of `scripts/release/mas-icu.ts`: the new names, reading Apple's ICU imports from
 * `nm`, and a real rename of a program built here (macOS with clang only).
 */

describe('renamedIcuSymbol', () => {
  it('swaps the first letter for m and keeps the length', () => {
    expect(renamedIcuSymbol('_ucal_open')).toBe('_mcal_open');
    expect(renamedIcuSymbol('_u_charType')).toBe('_m_charType');
    expect(renamedIcuSymbol('_unumrf_formatDoubleRange')).toHaveLength(
      '_unumrf_formatDoubleRange'.length
    );
  });

  it('refuses a name that is not an ICU C symbol', () => {
    expect(() => renamedIcuSymbol('_getaddrinfo')).toThrow('not an ICU C symbol');
    expect(() => renamedIcuSymbol('ucal_open')).toThrow('not an ICU C symbol');
  });
});

describe('systemIcuImports', () => {
  it('keeps only what nm says comes from libicucore, sorted and once', () => {
    const nm = [
      '                 (undefined) external _ucal_open (from libicucore)',
      '                 (undefined) external _getaddrinfo (from libSystem)',
      '                 (undefined) external _u_charType (from libicucore)',
      '                 (undefined) external _ucal_open (from libicucore)',
      ''
    ].join('\n');
    expect(systemIcuImports(nm)).toEqual(['_u_charType', '_ucal_open']);
  });
});

describe('plainIcuImports', () => {
  it('lists plain ICU names, and passes versioned, renamed and non-ICU ones', () => {
    const nm = [
      '_getaddrinfo',
      '_ucal_open',
      '_u_charType',
      '_ucal_open_78',
      '_mcal_open',
      '_uv_run',
      '_umask',
      '_uloc_toLanguageTag',
      ''
    ].join('\n');
    expect(plainIcuImports(nm)).toEqual(['_ucal_open', '_u_charType', '_uloc_toLanguageTag']);
  });

  it('reads the name out of an nm -m line too', () => {
    expect(
      plainIcuImports('                 (undefined) external _ubrk_clone (from libicucore)')
    ).toEqual(['_ubrk_clone']);
  });
});

const canBuild =
  process.platform === 'darwin' && Bun.spawnSync(['/usr/bin/clang', '--version']).exitCode === 0;

describe.skipIf(!canBuild)('renameImports on a real binary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'macho-imports-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (cmd: string[]) => {
    const result = Bun.spawnSync(cmd, { cwd: dir });
    if (result.exitCode !== 0 && cmd[0] !== './program') {
      throw new Error(`${cmd.join(' ')}: ${result.stderr.toString()}`);
    }
    return result.exitCode;
  };

  // A library with both names, and a program that calls the old one. In `beforeAll`: Bun runs a
  // skipped describe's body too, so the build at its top level ran clang on Windows and Linux.
  beforeAll(() => {
    writeFileSync(
      join(dir, 'lib.c'),
      'int ufoo_ret(void) { return 3; }\nint mfoo_ret(void) { return 7; }\n'
    );
    writeFileSync(
      join(dir, 'main.c'),
      'int ufoo_ret(void);\nint main(void) { return ufoo_ret(); }\n'
    );
    run([
      '/usr/bin/clang',
      '-dynamiclib',
      '-o',
      'libfoo.dylib',
      'lib.c',
      '-install_name',
      '@executable_path/libfoo.dylib'
    ]);
    run(['/usr/bin/clang', '-o', 'program', 'main.c', 'libfoo.dylib']);
  });

  it('calls the old name before the rename', () => {
    expect(run(['./program'])).toBe(3);
  });

  it('calls the new name after it, once re-signed', () => {
    const path = join(dir, 'program');
    const bytes = new Uint8Array(readFileSync(path));
    const result = renameImports(bytes, new Map([['_ufoo_ret', '_mfoo_ret']]));
    expect(result).toEqual({ fixups: 1, symtab: 1 });
    writeFileSync(path, bytes);
    run(['codesign', '--force', '--sign', '-', 'program']);
    expect(run(['./program'])).toBe(7);
  });

  it('refuses a name the binary does not import, and a change of length', () => {
    const bytes = new Uint8Array(readFileSync(join(dir, 'program')));
    expect(() => renameImports(bytes, new Map([['_ubar_ret', '_mbar_ret']]))).toThrow(
      'Not in the import table: _ubar_ret'
    );
    expect(() => renameImports(bytes, new Map([['_mfoo_ret', '_mfoo_rett']]))).toThrow(
      'changes the length'
    );
  });
});
