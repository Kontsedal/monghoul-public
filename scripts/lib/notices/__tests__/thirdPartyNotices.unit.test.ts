import { describe, expect, it } from 'bun:test';
import { type Metadata, normalClosure } from '../cargoCrates';
import { chooseLicenses, detectLicense, disallowed } from '../licenseExpression';
import { embeddedTypePackages, packageDirOf } from '../npmBundle';
import {
  type Component,
  fenceFor,
  isLicenseFileName,
  missingNotices,
  normalizeText,
  problems,
  renderNotices,
  resolveComponent,
  selectFiles
} from '../render';

const MIT_TEXT =
  'MIT License\n\nCopyright (c) 2020 A\n\nPermission is hereby granted, free of charge, to any ' +
  'person.\n\nThe above copyright notice and this permission notice shall be included in\nall copies.';
const APACHE_TEXT = 'Apache License\n  Version 2.0, January 2004\n\nTERMS AND CONDITIONS';
const STANDARD = { MIT: 'MIT License\n\nCopyright (c) <year> <copyright holders>\n', ISC: 'ISC' };

function npm(name: string, license: string, files: Component['files'] = []): Component {
  return { ecosystem: 'npm', name, version: '1.0.0', license, files, usedIn: ['sidecar'] };
}

describe('chooseLicenses', () => {
  it('keeps a single id', () => {
    expect(chooseLicenses('MIT')).toEqual(['MIT']);
  });

  it('takes the permissive side of a choice', () => {
    expect(chooseLicenses('(MIT OR GPL-3.0-or-later)')).toEqual(['MIT']);
    expect(chooseLicenses('(MPL-2.0 OR Apache-2.0)')).toEqual(['Apache-2.0']);
  });

  it('reads the old slash form as a choice', () => {
    expect(chooseLicenses('Apache-2.0 / MIT')).toEqual(['MIT']);
    expect(chooseLicenses('Unlicense/MIT')).toEqual(['MIT']);
  });

  it('keeps every part of an AND, inside brackets too', () => {
    expect(chooseLicenses('(MIT OR Apache-2.0) AND Unicode-3.0')).toEqual(['MIT', 'Unicode-3.0']);
    expect(chooseLicenses('(MIT AND Zlib)')).toEqual(['MIT', 'Zlib']);
  });

  it('keeps a WITH exception on its licence', () => {
    expect(chooseLicenses('Apache-2.0 WITH LLVM-exception')).toEqual([
      'Apache-2.0 WITH LLVM-exception'
    ]);
    expect(chooseLicenses('Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT')).toEqual(['MIT']);
  });

  it('prefers an option whose text the package ships', () => {
    const shipped = new Set(['CC0-1.0']);
    expect(chooseLicenses('CC0-1.0 OR MIT-0 OR Apache-2.0', shipped)).toEqual(['CC0-1.0']);
    expect(chooseLicenses('CC0-1.0 OR MIT-0 OR Apache-2.0')).toEqual(['Apache-2.0']);
  });

  it('returns nothing for an empty field', () => {
    expect(chooseLicenses('')).toEqual([]);
  });
});

describe('disallowed', () => {
  it('flags a licence outside the allowed set and an unknown exception', () => {
    expect(disallowed(['MIT', 'GPL-3.0-only'])).toEqual(['GPL-3.0-only']);
    expect(disallowed(['Apache-2.0 WITH LLVM-exception'])).toEqual([]);
    expect(disallowed(['Apache-2.0 WITH Other-exception'])).toEqual([
      'Apache-2.0 WITH Other-exception'
    ]);
  });
});

describe('detectLicense', () => {
  it('names a text by its wording', () => {
    expect(detectLicense(MIT_TEXT)).toBe('MIT');
    expect(detectLicense(APACHE_TEXT)).toBe('Apache-2.0');
    expect(detectLicense('Permission is hereby granted, free of charge, to any person.')).toBe(
      'MIT-0'
    );
    expect(
      detectLicense('This is free and unencumbered software released into the public domain')
    ).toBe('Unlicense');
    expect(detectLicense('hello')).toBeNull();
  });
});

describe('file names and texts', () => {
  it('knows a licence file name', () => {
    for (const name of ['LICENSE', 'LICENSE-MIT', 'licence.md', 'COPYING', 'NOTICE.txt']) {
      expect(isLicenseFileName(name)).toBe(true);
    }
    expect(isLicenseFileName('ThirdPartyNotices.txt')).toBe(true);
    expect(isLicenseFileName('THIRD-PARTY-NOTICES.md')).toBe(true);
    expect(isLicenseFileName('license.js')).toBe(false);
    expect(isLicenseFileName('README.md')).toBe(false);
  });

  it('normalizes line ends, a BOM, trailing spaces and blank edges', () => {
    expect(normalizeText('\uFEFF\r\n a  \r\nb\t\r\n\r\n')).toBe(' a\nb');
  });

  it('fences a text longer than its own backtick runs', () => {
    expect(fenceFor('plain')).toBe('```');
    expect(fenceFor('has ```` four')).toBe('`````');
  });
});

describe('selectFiles', () => {
  const files = [
    { name: 'LICENSE-APACHE', text: APACHE_TEXT },
    { name: 'LICENSE-MIT', text: MIT_TEXT },
    { name: 'NOTICE', text: 'Notice' }
  ];

  it('keeps the chosen licence and every notice', () => {
    expect(selectFiles(['MIT'], files).map((f) => f.name)).toEqual(['LICENSE-MIT', 'NOTICE']);
  });

  it('keeps every licence file when none holds a chosen licence', () => {
    const names = selectFiles(['ISC'], files).map((f) => f.name);
    expect(names).toEqual(['LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE']);
  });
});

describe('resolveComponent and problems', () => {
  it('falls back to the standard text when a package ships none', () => {
    const r = resolveComponent(npm('a', 'MIT'), STANDARD);
    expect(r.standardText).toBe(true);
    expect(r.texts[0]?.text).toContain('<copyright holders>');
  });

  it('reports a missing licence, a disallowed one and a missing standard text', () => {
    const found = problems(
      [
        npm('none', ''),
        npm('gpl', 'GPL-3.0-only', [{ name: 'LICENSE', text: 'x' }]),
        npm('b', 'Zlib')
      ],
      STANDARD
    );
    expect(found).toEqual([
      'npm none@1.0.0: declares no licence',
      'npm gpl@1.0.0: licence GPL-3.0-only is not in ALLOWED',
      'npm b@1.0.0: no standard text for Zlib'
    ]);
  });
});

describe('renderNotices', () => {
  const components = [
    npm('zeta', 'MIT', [{ name: 'LICENSE', text: MIT_TEXT }]),
    npm('alpha', 'MIT', [{ name: 'LICENSE', text: `${MIT_TEXT}\r\n` }]),
    npm('jszip', '(MIT OR GPL-3.0-or-later)', [{ name: 'LICENSE.markdown', text: MIT_TEXT }]),
    {
      ecosystem: 'cargo',
      name: 'crate',
      version: '0.1.0',
      license: 'ISC',
      files: [],
      usedIn: ['linux-x64']
    } satisfies Component
  ];
  const text = renderNotices({
    components,
    standardTexts: STANDARD,
    intro: 'Intro.',
    manual: '## Other components\n'
  });

  it('prints one text for packages that share it, sorted by name', () => {
    expect(text.match(/Permission is hereby granted/g)?.length).toBe(1);
    expect(text.indexOf('`alpha`')).toBeLessThan(text.indexOf('`zeta`'));
  });

  it('notes a declared choice and where a crate ships', () => {
    expect(text).toContain('- `jszip` 1.0.0 (sidecar; declared as `(MIT OR GPL-3.0-or-later)`)');
    expect(text).toContain('- `crate` 0.1.0 (linux-x64)');
    expect(text).toContain('These packages ship no licence file.');
  });

  it('gives the same output for the same input in another order', () => {
    const again = renderNotices({
      components: [...components].reverse(),
      standardTexts: STANDARD,
      intro: 'Intro.',
      manual: '## Other components\n'
    });
    expect(again).toBe(text);
    expect(text.endsWith('## Other components\n')).toBe(true);
  });
});

describe('missingNotices', () => {
  const echarts = npm('echarts', 'Apache-2.0', [
    { name: 'LICENSE', text: APACHE_TEXT },
    { name: 'NOTICE', text: '\nApache ECharts\nCopyright 2017 The ASF\n' }
  ]);

  it('names an Apache package whose NOTICE the root file does not carry', () => {
    expect(missingNotices([echarts], 'Monghoul\n', STANDARD)).toEqual(['echarts@1.0.0']);
    expect(missingNotices([echarts], 'Monghoul\n\nApache ECharts\n', STANDARD)).toEqual([]);
  });
});

describe('npm bundle helpers', () => {
  const root = '/repo';

  it('finds the package folder of a module path', () => {
    expect(packageDirOf(root, root, 'node_modules/foo/lib/a.js')).toBe('node_modules/foo');
    expect(packageDirOf(root, root, 'node_modules/@s/p/x.js?commonjs')).toBe('node_modules/@s/p');
    expect(packageDirOf(root, root, 'node_modules/a/node_modules/b/i.js')).toBe(
      'node_modules/a/node_modules/b'
    );
    expect(packageDirOf(root, '/repo/src/renderer', '../../node_modules/m/f.ttf')).toBe(
      'node_modules/m'
    );
    expect(packageDirOf(root, root, 'src/sidecar/index.ts')).toBeNull();
  });

  it('reads the packages whose type files the Vite config embeds', () => {
    const config = `{ path: 'node_modules/@types/lodash/index.d.ts' }, { root: 'node_modules/zod' }`;
    expect(embeddedTypePackages(config)).toEqual([
      'node_modules/@types/lodash',
      'node_modules/zod'
    ]);
  });
});

describe('normalClosure', () => {
  it('follows normal dependencies only and leaves the root out', () => {
    const metadata: Metadata = {
      packages: [],
      resolve: {
        root: 'app',
        nodes: [
          {
            id: 'app',
            deps: [
              { pkg: 'lib', dep_kinds: [{ kind: null }] },
              { pkg: 'builder', dep_kinds: [{ kind: 'build' }] },
              { pkg: 'tester', dep_kinds: [{ kind: 'dev' }] }
            ]
          },
          { id: 'lib', deps: [{ pkg: 'leaf', dep_kinds: [{ kind: null }] }] },
          { id: 'builder', deps: [{ pkg: 'tool', dep_kinds: [{ kind: null }] }] },
          { id: 'leaf', deps: [] }
        ]
      }
    };
    expect([...normalClosure(metadata)].sort()).toEqual(['leaf', 'lib']);
  });
});
