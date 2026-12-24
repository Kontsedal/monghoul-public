import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { METAINFO_FILES, withRelease } from '../metainfoRelease';

const ROOT = REPO_ROOT;

const XML = `<component>
  <!-- a comment that stays -->
  <releases>
    <release version="2.3.0" date="2026-12-11">
      <url type="details">https://github.com/Kontsedal/monghoul-public/releases/tag/v2.3.0</url>
    </release>
  </releases>
</component>
`;

describe('withRelease', () => {
  it('adds a final release at the top of the list, in the list indent', () => {
    const out = withRelease(XML, '3.0.0', '2026-12-21');
    expect(out).toBe(
      XML.replace(
        '  <releases>\n',
        '  <releases>\n' +
          '    <release version="3.0.0" date="2026-12-21">\n' +
          '      <url type="details">https://github.com/Kontsedal/monghoul-public/releases/tag/v3.0.0</url>\n' +
          '    </release>\n'
      )
    );
    expect(out.indexOf('3.0.0')).toBeLessThan(out.indexOf('2.3.0'));
  });

  it('changes nothing for a version that has an entry', () => {
    expect(withRelease(XML, '2.3.0', '2026-12-21')).toBe(XML);
  });

  it('changes nothing for a release candidate', () => {
    expect(withRelease(XML, '3.0.0-rc.1', '2026-12-21')).toBe(XML);
  });

  it('refuses a file with no release list, a bad version and a bad date', () => {
    expect(() => withRelease('<component/>', '3.0.0', '2026-12-21')).toThrow('<releases>');
    expect(() => withRelease(XML, 'v3.0.0', '2026-12-21')).toThrow('not x.y.z');
    expect(() => withRelease(XML, '3.0.0', '21.12.2026')).toThrow('YYYY-MM-DD');
  });

  it('finds the release list in both shipped files', () => {
    for (const file of METAINFO_FILES) {
      const xml = readFileSync(join(ROOT, file), 'utf8');
      expect(withRelease(xml, '99.0.0', '2026-12-21')).toContain('<release version="99.0.0"');
    }
  });
});
