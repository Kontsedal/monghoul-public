import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The deb, the rpm and the AppImage ship `src-tauri/`'s AppStream file and desktop entry, and the
 * Flathub build ships the copies in `packaging/flathub/`. A Linux software centre shows them, so
 * an edit to one copy that misses the other shows two descriptions of one app. Each pair may
 * differ in one line only, which `packaging/README.md` explains: the launchable of the AppStream
 * file and the icon of the desktop entry.
 */

const ROOT = REPO_ROOT;
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const LAUNCHABLE = /<launchable type="desktop-id">([^<]*)<\/launchable>/;

/** The AppStream file with its comments, blank lines and launchable taken out. */
function appstreamBody(xml: string): string {
  return xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(LAUNCHABLE, '<launchable/>')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n');
}

/** The desktop entry as key and value, with the `Icon` line taken out. */
function desktopEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) entries.set(line.slice(0, at), line.slice(at + 1).trimEnd());
  }
  return entries;
}

const TAURI_XML = read('src-tauri/com.monghoul.app.metainfo.xml');
const FLATHUB_XML = read('packaging/flathub/com.monghoul.app.metainfo.xml');
const TAURI_DESKTOP = desktopEntries(read('src-tauri/com.monghoul.app.desktop'));
const FLATHUB_DESKTOP = desktopEntries(read('packaging/flathub/com.monghoul.app.desktop'));

describe('the AppStream file and its Flathub copy', () => {
  it('match in every element but the launchable', () => {
    expect(appstreamBody(FLATHUB_XML)).toBe(appstreamBody(TAURI_XML));
  });

  it('name the desktop entry that each build installs', () => {
    expect(LAUNCHABLE.exec(TAURI_XML)?.[1]).toBe('Monghoul.desktop');
    expect(LAUNCHABLE.exec(FLATHUB_XML)?.[1]).toBe('com.monghoul.app.desktop');
    expect(read('packaging/flathub/com.monghoul.app.yml')).toContain(
      '/app/share/applications/com.monghoul.app.desktop'
    );
  });

  it('declare the licence and the repository', () => {
    expect(TAURI_XML).toContain('<project_license>Apache-2.0</project_license>');
    expect(TAURI_XML).toContain(
      '<url type="vcs-browser">https://github.com/Kontsedal/monghoul-public</url>'
    );
  });

  it('finds a difference that the comparison must catch', () => {
    const changed = TAURI_XML.replace('<name>Monghoul</name>', '<name>Renamed</name>');
    expect(appstreamBody(changed)).not.toBe(appstreamBody(TAURI_XML));
  });
});

describe('the desktop entry and its Flathub copy', () => {
  it('match in every key but the icon', () => {
    const tauri = new Map(TAURI_DESKTOP);
    const flathub = new Map(FLATHUB_DESKTOP);
    tauri.delete('Icon');
    flathub.delete('Icon');
    expect([...flathub]).toEqual([...tauri]);
  });

  it('name the icon that each build installs', () => {
    expect(TAURI_DESKTOP.get('Icon')).toBe('monghoul');
    expect(FLATHUB_DESKTOP.get('Icon')).toBe('com.monghoul.app');
  });

  // GTK names a Wayland window after the program, and GNOME finds the panel icon by an exact match
  // with this key. A capital letter here leaves the window with no icon.
  it('name the window by the binary, in the same case', () => {
    const binary = /^name = "([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))?.[1];
    expect(binary).toBeTruthy();
    expect(TAURI_DESKTOP.get('StartupWMClass')).toBe(binary);
    expect(FLATHUB_DESKTOP.get('StartupWMClass')).toBe(binary);
  });

  it('carry the AppStream summary as the comment', () => {
    const summary = /<summary>([^<]*)<\/summary>/.exec(TAURI_XML)?.[1];
    expect(summary).toBeTruthy();
    expect(TAURI_DESKTOP.get('Comment')).toBe(summary);
  });
});
