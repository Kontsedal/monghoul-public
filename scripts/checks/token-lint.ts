/**
 * The design-token rules of the renderer, checked over `src/renderer`.
 *
 * Each rule keeps a value on a named scale of the theme, so a theme change, a larger app font or a
 * new surface moves every use at once. happy-dom computes no style, so no rendered test can see
 * these, and Biome has no rule for a class string's tokens. The rules:
 *
 * - `raw-hex`: no hex colour in a `.tsx` or `.css` file. A colour comes from a theme variable.
 *   The theme (`theme/`, the theme editor in `features/themeEditor/` and `assets/base.css`, the
 *   theme's defaults) and the stories are out of scope: there a colour is the data being edited.
 * - `inline-colour`: no literal colour in an inline `style` of a `.tsx` file.
 * - `action-on-primary`: `text-action-text` never stands on `bg-primary`, in a class string, a
 *   CSS rule or an inline style. The action text is solved against the action fill only.
 * - `z-index`: no z-index over 1000 outside the `--z-*` scale in `assets/main.css`.
 * - `caps-tracking`: `uppercase` with a `tracking-wide*` step in one class string only on the
 *   listed badges, at the listed count per file.
 * - `modal-font-size`: no arbitrary `text-[…]` size and no inline `fontSize` under `features/modals`,
 *   but for the Monaco option bags that are listed.
 * - `css-font-size`: no literal font size in a `.css` file, so every size scales with the app font.
 *
 * An allowed file names its reason, and an entry that no longer matches is itself a finding, so
 * the lists cannot rot. Comments never count: a TypeScript file is read through the parser Vite
 * ships (oxc), and a CSS comment is removed first.
 *
 * Run: `bun run lint:tokens`
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseSync } from 'vite';

export interface Finding {
  rule: string;
  /** The path from `src/renderer`, with `/`. */
  file: string;
  line: number;
  text: string;
}

/** Files that may keep a hex colour, each with its reason. */
export const HEX_ALLOWED: Record<string, string> = {
  'bootFailure.tsx': 'the last screen of a failed boot draws before any theme has loaded',
  'components/colorPicker/index.tsx': 'the swatches are the values a user picks, not a style'
};

/**
 * The literal colours an inline style may keep, as `file: key: 'value'`, each with its reason. An
 * exact entry: a second literal in the same file is still a finding.
 */
export const INLINE_COLOUR_ALLOWED: Record<string, string> = {
  "workspace/modals/modalSystem.tsx: backgroundColor: 'rgba(0, 0, 0, 0.3)'":
    'the modal scrim is black at an opacity in every theme',
  "features/sidebar/components/noConnections/noConnections.view.tsx: backgroundColor: 'rgba(0,0,0,0.15)'":
    'the empty-state well is black at an opacity in every theme'
};

/** The files that may pair `uppercase` with a tracking step, and how many times. */
export const CAPS_ALLOWED: Record<string, number> = {
  // The sidebar's section titles: a navigation header the user scans down a column.
  'features/sidebar/components/sectionHeader.tsx': 1
};

/** Monaco's `fontSize` option is that library's API, not a CSS size. */
export const MONACO_FONT_SIZE: readonly string[] = [
  'features/modals/system/logsModal/detail/diffPanel.tsx',
  'features/modals/system/logsModal/logsModalBlocks.tsx'
];

/** The folders that hold modal windows: the modal system and the modals themselves. */
export const MODAL_FOLDERS: readonly string[] = ['features/modals/', 'workspace/modals/'];

const isModal = (file: string) => MODAL_FOLDERS.some((folder) => file.startsWith(folder));

/** CSS files that may keep a literal font size, each with its reason. */
export const CSS_FONT_SIZE_ALLOWED: Record<string, string> = {
  'assets/main.css': 'the Markdown preview and the editor chrome keep their own size ladder',
  'primitives/feedback/loader/loader.css': 'the loader is drawn before the theme sizes resolve'
};

const HEX = /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
const COLOUR_KEYS = new Set([
  'color',
  'background',
  'backgroundColor',
  'borderColor',
  'outlineColor',
  'fill',
  'stroke',
  'caretColor'
]);
/** A colour value that is not a theme variable or a keyword that defers to one. */
const LITERAL_COLOUR =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(|^\s*(?:white|black|red|green|blue|gray|grey|orange|yellow|purple)\s*$/;

interface Node {
  type: string;
  start: number;
  end: number;
  // The fields the rules read, by their ESTree names.
  expression?: Node;
  key?: Node;
  /** A string on an identifier, a node on a JSX attribute. */
  name?: unknown;
  properties?: Node[];
  /** A literal's value, a template's text or a child node, by `type`. */
  value?: unknown;
  [field: string]: unknown;
}

function* nodesOf(node: Node): Generator<Node> {
  yield node;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') yield* nodesOf(item);
    } else if (value && typeof value === 'object' && typeof (value as Node).type === 'string') {
      yield* nodesOf(value as Node);
    }
  }
}

/** A parsed TypeScript file: its nodes, its text with comments blanked, and a line lookup. */
function parseScript(name: string, text: string) {
  const parsed = parseSync(name.endsWith('.tsx') ? 'x.tsx' : 'x.ts', text);
  if (parsed.errors.length > 0) throw new Error(`${name} does not parse`);
  const chars = text.split('');
  for (const comment of parsed.comments) {
    for (let i = comment.start; i < comment.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  }
  return {
    program: parsed.program as unknown as Node,
    code: chars.join(''),
    lineOf: (at: number) => text.slice(0, at).split('\n').length
  };
}

/** Each string the code holds: a literal, a template's text, or JSX text and attribute values. */
function stringsOf(program: Node): Array<{ value: string; start: number }> {
  const found: Array<{ value: string; start: number }> = [];
  for (const node of nodesOf(program)) {
    if (node.type === 'Literal' && typeof node.value === 'string') {
      found.push({ value: node.value, start: node.start });
    } else if (node.type === 'TemplateElement') {
      found.push({
        value: (node.value as { raw?: string } | undefined)?.raw ?? '',
        start: node.start
      });
    }
  }
  return found;
}

/** A CSS text with its comments blanked, lines kept. */
const cssCode = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));

const lineAt = (text: string, at: number) => text.slice(0, at).split('\n').length;

/** The findings of one TypeScript file, by its path from `src/renderer`. */
export function scanScript(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const { program, lineOf } = parseScript(file, text);
  const strings = stringsOf(program);
  const add = (rule: string, at: number, found: string) =>
    findings.push({ rule, file, line: lineOf(at), text: found });

  const theme = file.startsWith('theme/') || file.startsWith('features/themeEditor/');
  if (file.endsWith('.tsx') && !file.endsWith('.stories.tsx') && !theme) {
    for (const { value, start } of strings) {
      for (const match of value.matchAll(HEX)) add('raw-hex', start, match[0]);
    }
  }
  for (const { value, start } of strings) {
    const tokens = value.split(/\s+/);
    if (tokens.includes('bg-primary') && tokens.includes('text-action-text')) {
      add('action-on-primary', start, value.trim());
    }
    if (/\buppercase\b/.test(value) && /\btracking-wide(?:r|st)?\b/.test(value)) {
      add('caps-tracking', start, value.trim());
    }
    // A class (`z-[9999]`), or CSS text in a string such as a `cssText` (`z-index:9999`).
    for (const match of value.matchAll(/(?:^|\s)z-\[(\d+)\]|z-index:\s*(\d+)/g)) {
      if (Number(match[1] ?? match[2]) > 1000) add('z-index', start, match[0].trim());
    }
    if (isModal(file)) {
      for (const match of value.matchAll(/(?:^|\s)(text-\[[^\]]+\])/g)) {
        add('modal-font-size', start, match[1] ?? '');
      }
    }
  }
  for (const node of nodesOf(program)) {
    if (node.type !== 'Property' || node.key?.type !== 'Identifier') continue;
    const key = node.key.name as string;
    const value = node.value as Node;
    if (key === 'zIndex' && value.type === 'Literal' && Number(value.value) > 1000) {
      add('z-index', node.start, `zIndex: ${value.value}`);
    }
    if (key === 'fontSize' && isModal(file) && !MONACO_FONT_SIZE.includes(file)) {
      add('modal-font-size', node.start, 'fontSize');
    }
  }
  if (file.endsWith('.tsx')) {
    for (const node of nodesOf(program)) {
      if (node.type !== 'JSXAttribute' || (node.name as Node | undefined)?.name !== 'style')
        continue;
      const object = (node.value as Node | undefined)?.expression;
      if (object?.type !== 'ObjectExpression') continue;
      const names = new Set<string>();
      for (const property of object.properties as Node[]) {
        const value = property.value as Node | undefined;
        const literal = value?.type === 'Literal' && typeof value.value === 'string';
        if (literal) names.add(value.value as string);
        const key = property.key?.name ?? property.key?.value;
        if (
          literal &&
          COLOUR_KEYS.has(key as string) &&
          LITERAL_COLOUR.test(value.value as string)
        ) {
          add('inline-colour', property.start, `${key}: '${value.value}'`);
        }
      }
      const all = [...names].join(' ');
      if (all.includes('--color-action-text') && all.includes('--color-primary)')) {
        add('action-on-primary', object.start, 'style');
      }
    }
  }
  return findings;
}

/** The findings of one CSS file, by its path from `src/renderer`. */
export function scanCss(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const code = cssCode(text);
  const add = (rule: string, at: number, found: string) =>
    findings.push({ rule, file, line: lineAt(code, at), text: found });
  const themeDefaults = file === 'assets/base.css';
  if (!themeDefaults) {
    for (const match of code.matchAll(HEX)) add('raw-hex', match.index ?? 0, match[0]);
  }
  for (const match of code.matchAll(/z-index:\s*(\d+)/g)) {
    if (file !== 'assets/main.css' && Number(match[1]) > 1000) {
      add('z-index', match.index ?? 0, match[0]);
    }
  }
  for (const match of code.matchAll(/font-size:\s*\d+(?:\.\d+)?(?:px|rem|em|pt)\b/g)) {
    add('css-font-size', match.index ?? 0, match[0]);
  }
  for (const rule of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = rule[2] ?? '';
    const text = /(?:^|[;\s])(?:color|--[\w-]*-color)\s*:\s*var\(--color-action-text\)/.test(body);
    const ground = /background(?:-color)?\s*:\s*var\(--color-primary\)/.test(body);
    const dayPicker =
      /--rdp-range_(?:start|end)-date-background-color\s*:\s*var\(--color-primary\)/.test(body);
    if ((text && ground) || dayPicker) {
      add('action-on-primary', rule.index ?? 0, (rule[1] ?? '').trim());
    }
  }
  return findings;
}

/**
 * The findings of a set of files, the allowed ones taken out, and one finding for each allowance
 * that no longer matches what it allows.
 */
export function lintTokens(files: ReadonlyMap<string, string>): Finding[] {
  const raw: Finding[] = [];
  for (const [file, text] of files) {
    if (file.endsWith('.css')) raw.push(...scanCss(file, text));
    else raw.push(...scanScript(file, text));
  }
  const kept = raw.filter((finding) => {
    if (finding.rule === 'raw-hex') return !(finding.file in HEX_ALLOWED);
    if (finding.rule === 'inline-colour') {
      return !(`${finding.file}: ${finding.text}` in INLINE_COLOUR_ALLOWED);
    }
    if (finding.rule === 'css-font-size') return !(finding.file in CSS_FONT_SIZE_ALLOWED);
    if (finding.rule === 'caps-tracking') return false;
    return true;
  });
  const count = (rule: string, file: string) =>
    raw.filter((each) => each.rule === rule && each.file === file).length;
  const stale = (rule: string, file: string, why: string) =>
    kept.push({ rule, file, line: 0, text: `stale allowance: ${why}` });
  // The caps rule allows a count per file, so a second label cannot hide beside a listed one.
  const caps = new Set(
    raw.filter((each) => each.rule === 'caps-tracking').map((each) => each.file)
  );
  const listed = Object.keys(CAPS_ALLOWED).filter((file) => files.has(file));
  for (const file of new Set([...caps, ...listed])) {
    const found = count('caps-tracking', file);
    if (found !== (CAPS_ALLOWED[file] ?? 0)) {
      for (const finding of raw.filter(
        (each) => each.rule === 'caps-tracking' && each.file === file
      )) {
        kept.push(finding);
      }
      if (file in CAPS_ALLOWED)
        stale('caps-tracking', file, `allows ${CAPS_ALLOWED[file]}, found ${found}`);
    }
  }
  // An allowance is checked only when its file is in the set, so a sample set can stay small.
  for (const entry of Object.keys(INLINE_COLOUR_ALLOWED)) {
    const file = entry.slice(0, entry.indexOf(': '));
    const found = raw.some(
      (each) => each.rule === 'inline-colour' && `${each.file}: ${each.text}` === entry
    );
    if (files.has(file) && !found)
      stale('inline-colour', file, `no ${entry.slice(file.length + 2)}`);
  }
  for (const [rule, allowed] of [
    ['raw-hex', HEX_ALLOWED],
    ['css-font-size', CSS_FONT_SIZE_ALLOWED]
  ] as const) {
    for (const file of Object.keys(allowed)) {
      if (files.has(file) && count(rule, file) === 0) stale(rule, file, 'nothing to allow');
    }
  }
  for (const file of MONACO_FONT_SIZE) {
    if (files.has(file) && !/\bfontSize\b/.test(parseScript(file, files.get(file) ?? '').code)) {
      stale('modal-font-size', file, 'no Monaco fontSize option');
    }
  }
  return kept.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * The renderer's `.ts`, `.tsx` and `.css` files under `root`, by path from it. A `__tests__`
 * folder is left out: a test may hold a raw value on purpose.
 */
export function rendererFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== '__tests__') walk(path);
      } else if (/\.(tsx?|css)$/.test(entry) && !entry.endsWith('.d.ts')) {
        files.set(relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'));
      }
    }
  };
  walk(root);
  return files;
}

export function main(): number {
  const root = resolve(import.meta.dir, '..', '..', 'src', 'renderer');
  const findings = lintTokens(rendererFiles(root));
  for (const finding of findings) {
    console.log(`src/renderer/${finding.file}:${finding.line}  ${finding.rule}  ${finding.text}`);
  }
  console.log(
    findings.length === 0
      ? 'token-lint: clean.'
      : `token-lint: ${findings.length} finding(s). The rules are at the top of scripts/checks/token-lint.ts.`
  );
  return findings.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main());
