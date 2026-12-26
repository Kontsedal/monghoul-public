#!/usr/bin/env bun
/**
 * Adds the release notes to the winget manifest that `wingetcreate update --out <folder>` wrote.
 * The `distribute` job of `release.yml` runs it before `wingetcreate submit`.
 *
 *   bun --no-install scripts/release/winget-notes.ts <version> <folder>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isVersion, notesFile } from '../lib/release/releaseDraft';
import { wingetNotes, withReleaseNotes } from '../lib/release/wingetNotes';

const [version = '', folder = ''] = process.argv.slice(2);
if (!isVersion(version) || folder === '') {
  console.error('Usage: bun --no-install scripts/release/winget-notes.ts <version> <folder>');
  process.exit(1);
}
const root = join(import.meta.dir, '..', '..');
const file = join(folder, 'Monghoul.Monghoul.locale.en-US.yaml');
const notes = wingetNotes(readFileSync(join(root, notesFile(version)), 'utf-8'));
writeFileSync(file, withReleaseNotes(readFileSync(file, 'utf-8'), notes));
console.log(`Added ${notes.length} characters of release notes to ${file}`);
