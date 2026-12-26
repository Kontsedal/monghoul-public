/**
 * The release notes in the winget manifest. `wingetcreate update` clears `ReleaseNotes` and has no
 * option that sets it, so `scripts/release/winget-notes.ts` adds it before the submission.
 */

/** The limit of `ReleaseNotes` in the winget manifest schema. */
export const WINGET_NOTES_LIMIT = 10_000;

const plain = (text: string) =>
  text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/`/g, '');

/**
 * A release log as plain text: the title, the summary and the highlights. A log with no
 * `## Highlights` gives every section. Whole lines are dropped from the end to fit `limit`.
 */
export function wingetNotes(log: string, limit = WINGET_NOTES_LIMIT): string {
  const [head = '', ...sections] = log.replace(/\r\n/g, '\n').split(/^## /m);
  const highlights = sections.filter((section) => /^Highlights\s*$/m.test(section.split('\n')[0]!));
  const body = (highlights.length > 0 ? highlights : sections).map((section) =>
    section
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('###'))
      .map((line) => line.replace(/^- \*\*(.+?)\*\* — /, '• $1: ').replace(/^- /, '• '))
      .join('\n')
  );
  const lines = plain([head.trim(), ...body].join('\n\n')).split('\n');
  while (lines.join('\n').trimEnd().length > limit) lines.pop();
  const notes = lines.join('\n').trimEnd();
  if (notes === '') throw new Error('The release log gives no notes for winget.');
  return notes;
}

/** The locale manifest with `notes` as its `ReleaseNotes`, in the line ending the file has. */
export function withReleaseNotes(manifest: string, notes: string): string {
  if (/^ReleaseNotes:/m.test(manifest)) throw new Error('The manifest has ReleaseNotes already.');
  const at = manifest.search(/^(ReleaseNotesUrl|ManifestType):/m);
  if (at < 0) throw new Error('The manifest has no ReleaseNotesUrl and no ManifestType.');
  const eol = manifest.includes('\r\n') ? '\r\n' : '\n';
  const block = ['ReleaseNotes: |-', ...notes.split('\n').map((line) => (line ? `  ${line}` : ''))];
  return manifest.slice(0, at) + block.join(eol) + eol + manifest.slice(at);
}
