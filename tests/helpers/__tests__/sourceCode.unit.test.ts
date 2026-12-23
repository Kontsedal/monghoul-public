import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { readSource, readSources, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The parsed source that the structural tests match on: a comment never counts as code, and a
 * string counts only in `code`, not in `bare`.
 */

const SAMPLE = sampleSource(
  'src/sidecar/sample.tsx',
  [
    "// createClient('x') in a comment",
    "import type { A } from './types';",
    "import { b } from 'bson';",
    "export * from './more';",
    '/* block: db.insert(operationLogs) */',
    "const text = 'createClient(';",
    'const made = createClient(options);',
    'const late = await import(`./lazy`);',
    'const other = await import(name);',
    'this.pool?.connect();',
    'const view = <p>createClient( {made as A}</p>;',
    'new MongoClient(uri);'
  ].join('\n')
);

describe('SourceFile', () => {
  it('blanks comments in code and keeps strings; bare blanks both, and the lines stay', () => {
    expect(SAMPLE.code).not.toContain('in a comment');
    expect(SAMPLE.code).not.toContain('operationLogs');
    expect(SAMPLE.code).toContain("'createClient('");
    expect(SAMPLE.bare).not.toContain("'createClient('");
    expect(SAMPLE.bare).toContain('createClient(options)');
    // JSX text is text, not a call.
    expect(SAMPLE.bare.match(/createClient\(/g)).toHaveLength(1);
    expect(SAMPLE.code.split('\n')).toHaveLength(SAMPLE.text.split('\n').length);
    expect(SAMPLE.lineOf(SAMPLE.bare.indexOf('createClient('))).toBe(7);
  });

  it('lists static, type-only, re-exported and dynamic imports', () => {
    expect(SAMPLE.imports).toEqual([
      { specifier: './types', typeOnly: true, kind: 'static', names: [] },
      { specifier: 'bson', typeOnly: false, kind: 'static', names: ['b'] },
      { specifier: './more', typeOnly: false, kind: 'static', names: ['*'] },
      { specifier: './lazy', typeOnly: false, kind: 'import', names: ['*'] },
      { specifier: '?', typeOnly: false, kind: 'import', names: ['*'] }
    ]);
    const names = sampleSource(
      'src/sidecar/n.ts',
      [
        "import M, { type T, MongoClient as C } from 'mongodb';",
        "import * as all from 'pg';",
        "export { Long as L, type Doc } from 'bson';",
        "const r = require('ws');"
      ].join('\n')
    ).imports;
    expect(names.map((each) => [each.specifier, each.names])).toEqual([
      ['mongodb', ['default', 'MongoClient']],
      ['pg', ['*']],
      ['bson', ['Long']],
      ['ws', ['*']]
    ]);
  });

  it('names each call and construction by its dotted callee', () => {
    expect(SAMPLE.calls).toEqual(['createClient', 'this.pool.connect', 'new MongoClient']);
  });

  it('a file that does not parse throws with its name', () => {
    expect(() => sampleSource('src/sidecar/broken.ts', 'const = ;').code).toThrow(
      'src/sidecar/broken.ts does not parse'
    );
  });

  it('reads the real tree: every file parses, and a known import is found', () => {
    const files = readSources('src/sidecar/platform');
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) expect(file.program.type).toBe('Program');
    expect(
      readSource('src/sidecar/platform/logger.ts').imports.some((each) => each.specifier === 'pino')
    ).toBe(true);
  });

  it('leaves out a __tests__ folder, so a rule over the source does not read the tests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-read-sources-'));
    try {
      mkdirSync(join(dir, 'sub', '__tests__'), { recursive: true });
      writeFileSync(join(dir, 'a.ts'), 'export const a = 1;');
      writeFileSync(join(dir, 'sub', 'b.ts'), 'export const b = 1;');
      writeFileSync(join(dir, 'sub', '__tests__', 'b.unit.test.ts'), 'export const t = 1;');
      const names = readSources(relative(REPO_ROOT, dir)).map((file) => file.name.split('/').pop());
      expect(names.sort()).toEqual(['a.ts', 'b.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
