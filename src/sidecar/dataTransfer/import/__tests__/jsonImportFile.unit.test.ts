import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  MAX_JSON_IMPORT_BYTES,
  readJsonImportFile
} from '@sidecar/dataTransfer/import/jsonImportFile';
import { rejection } from '@tests/helpers/rejection';

/**
 * `readJsonImportFile`: the shared read behind both JSON import paths.
 *
 * The size guard must cover both. A whole-directory import calls `ImportService.importFromJSON`
 * once per file, in process, so an unguarded 2 GB `.json` in a dump directory would take the
 * sidecar down with no message. These cases pin the guard where both paths share it.
 *
 * `maxBytes` is a parameter so the limit is testable without writing half a gigabyte to disk.
 */

const dirs: string[] = [];

function writeFixture(name: string, contents: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'monghoul-json-import-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readJsonImportFile', () => {
  it('reads a plain file whole', async () => {
    const path = writeFixture('a.json', '[{"a":1}]');
    expect(await readJsonImportFile(path)).toBe('[{"a":1}]');
  });

  it('inflates a .gz transparently', async () => {
    const path = writeFixture('a.json.gz', gzipSync(Buffer.from('{"a":1}\n{"a":2}\n')));
    expect(await readJsonImportFile(path)).toBe('{"a":1}\n{"a":2}\n');
  });

  it('refuses a file larger than the limit, naming both sizes', async () => {
    const path = writeFixture('big.json', 'x'.repeat(4 * 1024 * 1024));
    const err = await rejection(readJsonImportFile(path, 1024 * 1024));

    expect(err.message).toContain('File too large for JSON import');
    expect(err.message).toContain('4 MB');
    expect(err.message).toContain('1 MB');
  });

  it('does not advise NDJSON, which goes through the same whole-file read', async () => {
    const path = writeFixture('big.json', 'x'.repeat(2 * 1024 * 1024));
    const err = await rejection(readJsonImportFile(path, 1024 * 1024));

    // The message must not advise NDJSON for large files: NDJSON is parsed from the same resident
    // string, so the advice could not work. It says what actually helps.
    expect(err.message).not.toContain('NDJSON');
    expect(err.message).toContain('split the file');
  });

  it('measures a .gz by its INFLATED size, not its size on disk', async () => {
    // ~2 MB of highly compressible text: a few kB on disk, over the 1 MB limit once inflated.
    const path = writeFixture('big.json.gz', gzipSync(Buffer.from('a'.repeat(2 * 1024 * 1024))));
    const err = await rejection(readJsonImportFile(path, 1024 * 1024));

    expect(err.message).toContain('File too large for JSON import');
    expect(err.message).toContain('inflated');
  });

  it('defaults to a 500 MB ceiling', () => {
    expect(MAX_JSON_IMPORT_BYTES).toBe(500 * 1024 * 1024);
  });
});
