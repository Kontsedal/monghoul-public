import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { YAML } from 'bun';
import { WINGET_NOTES_LIMIT, wingetNotes, withReleaseNotes } from '../wingetNotes';

const LOG = `Monghoul 1.2.3

One fix: a [link](https://example.com) and \`code\`.

## Fixed

### Database Map

- **The map: a fix** — It has the \`background\` of the theme.
`;

const MANIFEST = `PackageVersion: 1.2.3
Tags:
- sql
ReleaseNotesUrl: https://example.com/v1.2.3
ManifestType: defaultLocale
`;

const log = (version: string) =>
  readFileSync(join(REPO_ROOT, 'release-logs', `${version}.md`), 'utf-8');

describe('wingetNotes', () => {
  it('writes the title, the summary and each section as plain text', () => {
    expect(wingetNotes(LOG)).toBe(
      'Monghoul 1.2.3\n\nOne fix: a link and code.\n\nFixed\n' +
        '• The map: a fix: It has the background of the theme.'
    );
  });

  it('gives the same text for a log with Windows line endings', () => {
    expect(wingetNotes(LOG.replaceAll('\n', '\r\n'))).toBe(wingetNotes(LOG));
  });

  it('keeps only the highlights of a log that has them', () => {
    const notes = wingetNotes(log('3.0.0'));
    expect(notes).toContain('\nHighlights\n• Free and open source: ');
    expect(notes).not.toContain('Before you update');
  });

  it('drops whole lines from the end to fit the limit', () => {
    const long = `${LOG}${'- **More** — text.\n'.repeat(1000)}`;
    const notes = wingetNotes(long);
    expect(notes.length).toBeLessThanOrEqual(WINGET_NOTES_LIMIT);
    expect(notes.endsWith('• More: text.')).toBe(true);
  });

  it('refuses an empty log', () => {
    expect(() => wingetNotes('\n')).toThrow('no notes');
  });
});

describe('withReleaseNotes', () => {
  for (const [name, manifest] of [
    ['LF', MANIFEST],
    ['CRLF', MANIFEST.replaceAll('\n', '\r\n')]
  ] as const) {
    it(`adds notes that YAML reads back, and keeps the rest (${name})`, () => {
      const notes = wingetNotes(log('3.0.2'));
      const out = withReleaseNotes(manifest, notes);
      const { ReleaseNotes, ...rest } = YAML.parse(out) as Record<string, unknown>;
      expect(ReleaseNotes).toBe(notes);
      expect(rest).toEqual(YAML.parse(manifest) as Record<string, unknown>);
      expect(/[^\r]\n/.test(out)).toBe(name === 'LF');
    });
  }

  it('refuses a manifest that has notes or is not one', () => {
    expect(() => withReleaseNotes(withReleaseNotes(MANIFEST, 'a'), 'b')).toThrow('already');
    expect(() => withReleaseNotes('a: 1\n', 'b')).toThrow('ManifestType');
  });
});
