import { readRendererSource } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

/**
 * The palette's and the hotkeys modal's own values: the surface corner on the palette, spaced caps
 * only on the palette's chips at one spacing, and the 24px rung of the key buttons. The tree-wide
 * rules (no literal font size, no spaced caps outside the badges) are `bun run lint:tokens`. These
 * stay here because each is one value in one file, which no tree-wide rule names.
 */
const PALETTE = readRendererSource('features/commandPalette/commandPalette.css');
const HOTKEYS = readRendererSource('features/modals/system/hotkeysModal/hotkeysModal.css');

/** Each rule's selector with its body, for a check that names the rule it fails on. */
function rules(css: string): Array<{ selector: string; body: string }> {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim(),
    body: m[2]!
  }));
}

describe('the CSS files keep to the named scales', () => {
  it('gives the palette the surface corner, 8px', () => {
    const shell = rules(PALETTE).find((r) => r.selector === '.command-palette');
    expect(shell?.body).toContain('border-radius: 8px');
  });

  it('spaces caps only on the palette chips, at one spacing', () => {
    const spaced = rules(PALETTE).filter((r) => r.body.includes('letter-spacing'));
    expect(spaced.map((r) => r.selector)).toEqual([
      '.command-palette-mode',
      '.command-palette-item-tag',
      '.command-palette-preview-badge'
    ]);
    for (const rule of spaced) expect(rule.body).toContain('letter-spacing: 0.04em');
  });

  it('puts the hotkeys icon buttons on the 24px rung, the height of the keys', () => {
    const button = rules(HOTKEYS).find((r) => r.selector === '.kb-icon-btn');
    expect(button?.body).toContain('width: 24px');
    expect(button?.body).toContain('height: 24px');
  });
});
