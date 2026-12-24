/**
 * The map as one standalone SVG document, for Export image. It draws what `mapCanvas.tsx` draws,
 * from the same boxes, layout and geometry, so the image and the tab agree about every row and
 * line. The colours are resolved from a theme rather than read off the page, so any theme can be
 * exported, and a light one reads best in a document.
 *
 * Nothing here measures text: the rows are monospace, so a label is cut at a character count,
 * the way the tab's ellipsis would cut it.
 */
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { isSolid, type MapBox, shownTier } from '../mapModel';
import { boxHeight, edgePath, MAP_GEOMETRY } from './mapGeometry';
import type { MapLayout } from './mapLayout';

export type SvgColors = {
  background: string;
  box: string;
  border: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  warning: string;
  /** The colour of a type word: its type's, an array's for `T[]`, the tertiary for `mixed`. */
  type: (type: string) => string;
};

export type SvgOptions = {
  /** The line above the map: "shop on prod-eu · 29 Sep 2026". */
  title?: string;
  legend: boolean;
  types: boolean;
  findingMarks: boolean;
  colors: SvgColors;
};

const g = MAP_GEOMETRY;
const MONO = "ui-monospace, 'JetBrains Mono', SFMono-Regular, Menlo, Consolas, monospace";
const SANS = "system-ui, -apple-system, 'Segoe UI', sans-serif";
/** A 10px monospace character, for cutting a label to the box. */
const CHAR = 6.1;
const TITLE_HEIGHT = 28;
const LEGEND_HEIGHT = 26;

const esc = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function cut(text: string, chars: number): string {
  return text.length <= chars ? text : `${text.slice(0, Math.max(1, chars - 1))}…`;
}

function count(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function drawBox(box: MapBox, x: number, y: number, o: SvgOptions): string {
  const c = o.colors;
  const height = boxHeight(box);
  const parts = [
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="${g.boxWidth - 1}" height="${height - 1}" rx="7" fill="${c.box}" stroke="${c.border}"/>`,
    `<line x1="${x}" y1="${y + g.headerHeight}" x2="${x + g.boxWidth}" y2="${y + g.headerHeight}" stroke="${c.border}"/>`,
    `<text x="${x + 8}" y="${y + 18}" font-family="${MONO}" font-size="11" font-weight="600" fill="${c.text}">${esc(cut(box.name, 20))}</text>`
  ];
  if (box.documents !== undefined) {
    parts.push(
      `<text x="${x + g.boxWidth - 8}" y="${y + 18}" text-anchor="end" font-family="${SANS}" font-size="10" fill="${c.textTertiary}">${count(box.documents)}</text>`
    );
  }
  box.rows.forEach((row, i) => {
    const ry = y + g.headerHeight + g.rowHeight * i + 12.5;
    const indent = row.depth * g.indent;
    const mark = o.findingMarks && row.findings.length > 0;
    const typeText = o.types ? row.type : '';
    const right = (typeText.length + (mark ? 2 : 0)) * CHAR + (typeText ? 6 : 0);
    const room = Math.floor((g.boxWidth - 16 - indent - right) / CHAR);
    const strong = row.relationshipId !== undefined || row.isTarget;
    const label = `${row.label}${row.optional ? '?' : ''}`;
    parts.push(
      `<text x="${x + 8 + indent}" y="${ry}" font-family="${MONO}" font-size="10"${strong ? ' font-weight="600"' : ''} fill="${strong ? c.text : c.textSecondary}">${esc(cut(label, room))}</text>`
    );
    let end = x + g.boxWidth - 8;
    if (mark) {
      // The triangle the tab draws: a shape as well as a colour.
      parts.push(
        `<path d="M${end - 4.5} ${ry - 8} L${end} ${ry} L${end - 9} ${ry} Z" fill="none" stroke="${c.warning}" stroke-width="1.2" stroke-linejoin="round"/>`
      );
      end -= 13;
    }
    if (typeText) {
      parts.push(
        `<text x="${end}" y="${ry}" text-anchor="end" font-family="${MONO}" font-size="10" fill="${c.type(row.type)}">${esc(typeText)}</text>`
      );
    }
  });
  if (box.hidden > 0) {
    const my = y + g.headerHeight + g.rowHeight * box.rows.length;
    parts.push(
      `<line x1="${x}" y1="${my}" x2="${x + g.boxWidth}" y2="${my}" stroke="${c.border}"/>`,
      `<text x="${x + 8}" y="${my + 14.5}" font-family="${SANS}" font-size="10" fill="${c.textTertiary}">${box.hidden} more fields</text>`
    );
  }
  return parts.join('');
}

export function renderMapSvg(args: {
  boxes: readonly MapBox[];
  layout: MapLayout;
  relationships: readonly DatabaseMapRelationship[];
  options: SvgOptions;
}): { svg: string; width: number; height: number } {
  const { boxes, layout, relationships, options } = args;
  const c = options.colors;
  const top = options.title ? TITLE_HEIGHT : 0;
  const bottom = options.legend ? LEGEND_HEIGHT : 0;
  const width = Math.ceil(layout.width);
  const height = Math.ceil(layout.height + top + bottom);
  const byName = new Map(boxes.map((box) => [box.name, box]));

  const edges: string[] = [];
  for (const r of relationships) {
    const source = byName.get(r.source.collection);
    const target = byName.get(r.target.collection);
    const sp = layout.positions[r.source.collection];
    const tp = layout.positions[r.target.collection];
    if (!source || !target || !sp || !tp) continue;
    const path = edgePath(
      sp,
      source.rows.findIndex((row) => row.path === r.source.path),
      tp,
      target.rows.findIndex((row) => row.path === r.target.path),
      source === target
    );
    const dash = isSolid(shownTier(r)) ? '' : ' stroke-dasharray="5 4"';
    edges.push(
      `<path d="${path.d}" fill="none" stroke="${c.textTertiary}" stroke-width="1.25"${dash}/><path d="${path.arrow}" fill="${c.textTertiary}"/>`
    );
  }

  const drawn = boxes
    .map((box) => {
      const p = layout.positions[box.name];
      return p ? drawBox(box, p.x, p.y, options) : '';
    })
    .join('');

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${c.background}"/>`
  ];
  if (options.title) {
    parts.push(
      `<text x="${g.margin}" y="19" font-family="${SANS}" font-size="11" fill="${c.textSecondary}">${esc(options.title)}</text>`
    );
  }
  parts.push(`<g transform="translate(0 ${top})">${edges.join('')}${drawn}</g>`);
  if (options.legend) {
    const ly = top + layout.height + 15;
    parts.push(
      `<path d="M${g.margin} ${ly - 3.5}h22" stroke="${c.textTertiary}" stroke-width="1.5"/>`,
      `<text x="${g.margin + 28}" y="${ly}" font-family="${SANS}" font-size="10" fill="${c.textTertiary}">Verified</text>`,
      `<path d="M${g.margin + 84} ${ly - 3.5}h22" stroke="${c.textTertiary}" stroke-width="1.5" stroke-dasharray="5 4"/>`,
      `<text x="${g.margin + 112}" y="${ly}" font-family="${SANS}" font-size="10" fill="${c.textTertiary}">Likely</text>`
    );
  }
  parts.push('</svg>');
  return { svg: parts.join(''), width, height };
}
