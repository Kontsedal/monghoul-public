/**
 * The `<release>` list of the AppStream file. A Linux software centre shows the newest entry as the
 * app's latest version, so `scripts/release/bump-version.ts` adds each final release here when
 * `release:prepare` bumps the version.
 *
 * The edit is a text insert, not a parse and a rewrite, so the comments and the layout of the file
 * stay as they are.
 */

/** The two AppStream files. They hold the same releases; `appstreamCopies.unit.test.ts` checks it. */
export const METAINFO_FILES = [
  'src-tauri/com.monghoul.app.metainfo.xml',
  'packaging/flathub/com.monghoul.app.metainfo.xml'
] as const;

const RELEASES_URL = 'https://github.com/Kontsedal/monghoul-public/releases/tag';

/**
 * `xml` with an entry for `version` at the top of `<releases>`, dated `date` (`YYYY-MM-DD`).
 *
 * A release candidate gets no entry, because a software centre would then offer it as the latest
 * version. A version that has an entry keeps it, so a second run changes nothing.
 */
export function withRelease(xml: string, version: string, date: string): string {
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Error(`${version} is not x.y.z.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${date} is not YYYY-MM-DD.`);
  if (version.includes('-')) return xml;
  if (xml.includes(`<release version="${version}"`)) return xml;
  const open = /^([ \t]*)<releases>\r?\n/m.exec(xml);
  if (!open) throw new Error('The AppStream file has no <releases> element.');
  const indent = `${open[1]}  `;
  const entry =
    `${indent}<release version="${version}" date="${date}">\n` +
    `${indent}  <url type="details">${RELEASES_URL}/v${version}</url>\n` +
    `${indent}</release>\n`;
  const at = open.index + open[0].length;
  return xml.slice(0, at) + entry + xml.slice(at);
}
