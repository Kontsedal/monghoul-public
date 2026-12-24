import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  CAPS_ALLOWED,
  lintTokens,
  MONACO_FONT_SIZE,
  rendererFiles,
  scanCss,
  scanScript
} from '../token-lint';

/**
 * The design-token lint (`bun run lint:tokens`): each rule catches a planted violation, skips a
 * comment and a theme variable, and finds the real uses it is about in the renderer.
 */

const rulesOf = (findings: Array<{ rule: string }>) => findings.map((finding) => finding.rule);

describe('the token rules catch a planted violation', () => {
  it('raw-hex: a hex colour in a class string or CSS, not an entity, a comment or a variable', () => {
    expect(
      rulesOf(scanScript('features/x.tsx', "const c = <p className='text-[#ff0000]' />;"))
    ).toEqual(['raw-hex']);
    expect(rulesOf(scanCss('features/x.css', '.a { color: #fff; }'))).toEqual(['raw-hex']);
    expect(rulesOf(scanScript('features/x.tsx', 'const c = <p>&#9654;</p>;'))).toEqual([]);
    expect(rulesOf(scanScript('features/x.tsx', '// #ff0000\nexport {};'))).toEqual([]);
    expect(
      rulesOf(scanCss('features/x.css', '/* #fff */ .a { color: var(--color-error); }'))
    ).toEqual([]);
    // The theme's own files hold its colours.
    expect(rulesOf(scanScript('theme/defaults.tsx', "const c = '#18181c';"))).toEqual([]);
    expect(rulesOf(scanCss('assets/base.css', ':root { --color-primary: #2cba7a; }'))).toEqual([]);
  });

  it('inline-colour: a literal colour in a style, not a theme variable', () => {
    expect(
      rulesOf(scanScript('features/x.tsx', "const c = <p style={{ color: 'rgb(1, 2, 3)' }} />;"))
    ).toEqual(['inline-colour']);
    expect(
      rulesOf(
        scanScript('features/x.tsx', "const c = <p style={{ color: 'var(--color-error)' }} />;")
      )
    ).toEqual([]);
  });

  it('action-on-primary: in a class string, a CSS rule and an inline style', () => {
    expect(
      rulesOf(
        scanScript('features/x.tsx', "const c = <b className='bg-primary text-action-text' />;")
      )
    ).toEqual(['action-on-primary']);
    expect(
      rulesOf(
        scanCss(
          'features/x.css',
          '.b { color: var(--color-action-text); background: var(--color-primary); }'
        )
      )
    ).toEqual(['action-on-primary']);
    const style =
      "const c = <b style={{ color: 'var(--color-action-text)', background: 'var(--color-primary)' }} />;";
    expect(rulesOf(scanScript('features/x.tsx', style))).toEqual(['action-on-primary']);
    expect(
      rulesOf(
        scanScript('features/x.tsx', "const c = <b className='bg-action text-action-text' />;")
      )
    ).toEqual([]);
  });

  it('z-index: a literal over 1000 as a class, a style or CSS, outside the scale', () => {
    expect(rulesOf(scanScript('features/x.tsx', "const c = <p className='z-[9999]' />;"))).toEqual([
      'z-index'
    ]);
    expect(rulesOf(scanScript('features/x.ts', 'const s = { zIndex: 5000 };'))).toEqual([
      'z-index'
    ]);
    expect(
      rulesOf(scanScript('features/x.ts', "el.style.cssText = 'position:fixed;z-index:9999';"))
    ).toEqual(['z-index']);
    expect(rulesOf(scanCss('features/x.css', '.a { z-index: 2000; }'))).toEqual(['z-index']);
    expect(rulesOf(scanCss('features/x.css', '.a { z-index: 10; }'))).toEqual([]);
    expect(rulesOf(scanCss('assets/main.css', ':root { --z-toast: 4000; }'))).toEqual([]);
  });

  it('caps-tracking: uppercase with a tracking step in one string, in either order', () => {
    const planted = "const c = <h3 className='tracking-wider font-medium uppercase' />;";
    expect(rulesOf(scanScript('features/x.tsx', planted))).toEqual(['caps-tracking']);
    const apart = "const a = 'uppercase';\nconst b = 'tracking-wide';";
    expect(rulesOf(scanScript('features/x.tsx', apart))).toEqual([]);
    // A file over its allowed count fails, with the allowance named.
    const listed = Object.keys(CAPS_ALLOWED)[0] as string;
    const twice = `const a = 'uppercase tracking-wide';\nconst b = 'uppercase tracking-wider';`;
    expect(rulesOf(lintTokens(new Map([[listed, twice]])))).toEqual([
      'caps-tracking',
      'caps-tracking',
      'caps-tracking'
    ]);
  });

  it('modal-font-size: an arbitrary size or an inline fontSize in a modal folder', () => {
    expect(
      rulesOf(scanScript('features/modals/x.tsx', "const c = <p className='text-[9px]' />;"))
    ).toEqual(['modal-font-size']);
    expect(
      rulesOf(scanScript('workspace/modals/x.tsx', "const c = <p className='text-[9px]' />;"))
    ).toEqual(['modal-font-size']);
    expect(rulesOf(scanScript('features/modals/x.tsx', 'const s = { fontSize: 12 };'))).toEqual([
      'modal-font-size'
    ]);
    expect(
      rulesOf(scanScript('features/sidebar/x.tsx', "const c = <p className='text-[9px]' />;"))
    ).toEqual([]);
  });

  it('css-font-size: a literal size in CSS, not a variable', () => {
    expect(rulesOf(scanCss('features/x.css', '.a { font-size: 14px; }'))).toEqual([
      'css-font-size'
    ]);
    expect(rulesOf(scanCss('features/x.css', '.a { font-size: var(--font-size-sm); }'))).toEqual(
      []
    );
  });

  it('an allowance that no longer matches is a finding', () => {
    const findings = lintTokens(new Map([['components/colorPicker/index.tsx', 'export {};']]));
    expect(findings).toEqual([
      {
        rule: 'raw-hex',
        file: 'components/colorPicker/index.tsx',
        line: 0,
        text: 'stale allowance: nothing to allow'
      }
    ]);
  });
});

describe('the token rules read the renderer, not its tests', () => {
  it('leaves out a __tests__ folder, where a test may hold a raw value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-token-lint-'));
    try {
      mkdirSync(join(dir, 'feature', '__tests__'), { recursive: true });
      writeFileSync(join(dir, 'feature', 'view.tsx'), 'export const v = 1;');
      writeFileSync(
        join(dir, 'feature', '__tests__', 'view.client.test.tsx'),
        "const c = '#123456';"
      );
      expect([...rendererFiles(dir).keys()]).toEqual(['feature/view.tsx']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the token rules read the real renderer', () => {
  const files = rendererFiles(join(REPO_ROOT, 'src/renderer'));

  it('is clean', () => {
    expect(lintTokens(files)).toEqual([]);
  });

  it('the control: the files use the theme tokens the rules point to', () => {
    const all = [...files.values()].join('\n');
    expect(all.match(/var\(--color-/g)?.length ?? 0).toBeGreaterThan(100);
    expect(all.match(/var\(--z-/g)?.length ?? 0).toBeGreaterThan(5);
    expect(all.match(/\btext-(?:10|11|xs|sm)\b/g)?.length ?? 0).toBeGreaterThan(100);
    // And each rule with an allowance finds what it allows.
    const raw = [...files].flatMap(([file, text]) =>
      file.endsWith('.css') ? scanCss(file, text) : scanScript(file, text)
    );
    expect([...new Set(rulesOf(raw))].sort()).toEqual([
      'caps-tracking',
      'css-font-size',
      'inline-colour',
      'raw-hex'
    ]);
    // The Monaco option bags the modal rule lets through still hold a fontSize.
    for (const file of MONACO_FONT_SIZE) expect(files.get(file)).toMatch(/\bfontSize\b/);
  });
});
