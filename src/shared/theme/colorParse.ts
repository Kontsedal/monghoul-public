/**
 * The DOM-free colour parser that the renderer's theme layer and the sidecar share.
 *
 * It reads the forms a theme stores and an MCP client sends: `#rgb`, `#rrggbb`, `#rrggbbaa`, the
 * comma forms of `rgb()`, `rgba()`, `hsl()` and `hsla()`, the CSS named colours and
 * `transparent`. The renderer's `colorToRgba` asks it first and keeps the browser as the last
 * resort for any other CSS syntax. `theme_create` asks it for the editor base, so the sidecar and
 * the renderer agree on whether a background is dark.
 */
import { CSS_NAMED_COLORS } from './namedColors';

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export const HEX_COLOR_RE = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

const clampByte = (n: number): number => Math.round(Math.max(0, Math.min(255, n)));
/** Three decimals, which is what browsers report and what CSS text should carry. */
const clampAlpha = (n: number): number => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

function parseHexColor(value: string): RGBA | null {
  if (!HEX_COLOR_RE.test(value)) return null;
  const body = value.slice(1);
  const full =
    body.length === 3
      ? body
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : body;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
    a: full.length === 8 ? clampAlpha(parseInt(full.slice(6, 8), 16) / 255) : 1
  };
}

/** `rgb()` and `rgba()` in the comma form the app writes. */
function parseRgbColor(value: string): RGBA | null {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (!m) return null;
  return {
    r: clampByte(Number(m[1])),
    g: clampByte(Number(m[2])),
    b: clampByte(Number(m[3])),
    a: m[4] === undefined ? 1 : clampAlpha(Number(m[4]))
  };
}

function parseHslColor(value: string): RGBA | null {
  const m = /^hsla?\(\s*(\d+)\s*,\s*(\d+)%\s*,\s*(\d+)%\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (!m) return null;
  const h = ((Number(m[1]) % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, Number(m[2]))) / 100;
  const l = Math.max(0, Math.min(100, Number(m[3]))) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const mid = l - c / 2;
  const sector = Math.floor(h / 60) % 6;
  const [r, g, b] = (
    [
      [c, x, 0],
      [x, c, 0],
      [0, c, x],
      [0, x, c],
      [x, 0, c],
      [c, 0, x]
    ] as const
  )[sector]!;
  return {
    r: clampByte((r + mid) * 255),
    g: clampByte((g + mid) * 255),
    b: clampByte((b + mid) * 255),
    a: m[4] === undefined ? 1 : clampAlpha(Number(m[4]))
  };
}

function parseNamedColor(value: string): RGBA | null {
  const name = value.toLowerCase();
  if (name === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = CSS_NAMED_COLORS[name];
  return hex ? parseHexColor(hex) : null;
}

/** Every form this module reads, or `null` for anything else. */
export function parseCssColor(color: string): RGBA | null {
  if (typeof color !== 'string') return null;
  const value = color.trim();
  if (value === '') return null;
  return (
    parseHexColor(value) ?? parseRgbColor(value) ?? parseHslColor(value) ?? parseNamedColor(value)
  );
}

/** WCAG relative luminance of an opaque colour's channels, 0 (black) to 1 (white). */
export function luminanceOf({ r, g, b }: RGBA): number {
  const [rs, gs, bs] = [r / 255, g / 255, b / 255].map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * rs! + 0.7152 * gs! + 0.0722 * bs!;
}

/** The luminance under which a colour counts as dark: where black and white text tie. */
export const DARK_LUMINANCE = 0.179;
