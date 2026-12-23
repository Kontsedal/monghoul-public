/**
 * Font picker — queries OS-installed fonts via queryLocalFonts() API
 * Falls back to a curated list of common fonts when the API is unavailable.
 * Verifies font availability via document.fonts.check() so only renderable
 * fonts are shown.
 */

import { SearchInput } from '@renderer/primitives/form/searchInput';
import { cn } from '@renderer/utils/cn';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdExpandMore } from 'react-icons/md';

// Curated fallback list of common fonts (cross-platform)
const FALLBACK_FONTS = [
  'IBM Plex Sans',
  'Inter',
  'Arial',
  'Helvetica Neue',
  'Helvetica',
  'Segoe UI',
  'Roboto',
  'Noto Sans',
  'Ubuntu',
  'Cantarell',
  'Fira Sans',
  'Open Sans',
  'Lato',
  'Source Sans Pro',
  'SF Pro Display',
  'SF Mono',
  'JetBrains Mono',
  'Fira Code',
  'Source Code Pro',
  'Cascadia Code',
  'Consolas',
  'Monaco',
  'Menlo',
  'Courier New',
  'IBM Plex Mono',
  'Inconsolata',
  'Victor Mono',
  'Georgia',
  'Times New Roman',
  'Palatino',
  'Garamond'
];

const MONO_KEYWORDS = /mono|code|consol|courier/i;

const MONO_FONTS = new Set([
  'SF Mono',
  'JetBrains Mono',
  'Fira Code',
  'Source Code Pro',
  'Cascadia Code',
  'Consolas',
  'Monaco',
  'Menlo',
  'Courier New',
  'IBM Plex Mono',
  'Inconsolata',
  'Victor Mono'
]);

interface FontInfo {
  family: string;
  isMono?: boolean;
}

/** Check whether a font family is actually renderable by the browser */
function isFontAvailable(family: string): boolean {
  try {
    return document.fonts.check(`16px "${family}"`);
  } catch {
    return true; // If check fails, assume available
  }
}

/**
 * One classifier for both paths. Testing only `MONO_FONTS` would let a monospace family added to
 * `FALLBACK_FONTS` alone vanish silently from a `monoOnly` picker.
 */
const toFontInfo = (family: string): FontInfo => ({
  family,
  isMono: MONO_FONTS.has(family) || MONO_KEYWORDS.test(family)
});

/**
 * Cache the font list so it is not re-queried on every mount — but with a TTL, not for the life of
 * the process: a font installed while Monghoul is running would otherwise never appear until a
 * restart. It is re-read when the picker is opened past the TTL.
 */
let cachedFonts: FontInfo[] | null = null;
let cachedAt = 0;
const FONT_CACHE_TTL_MS = 60_000;

/** The Local Font Access API, which the DOM types do not declare. */
type LocalFontAccess = { queryLocalFonts: () => Promise<{ family: string }[]> };

async function loadSystemFonts(): Promise<FontInfo[]> {
  if (cachedFonts && Date.now() - cachedAt < FONT_CACHE_TTL_MS) return cachedFonts;

  try {
    // queryLocalFonts is available in Chromium 103+ (Tauri WebView)
    if ('queryLocalFonts' in window) {
      const fonts = await (window as Window & LocalFontAccess).queryLocalFonts();
      const families = new Set<string>();
      for (const font of fonts) {
        const name: string = font.family;
        // Skip macOS system-internal fonts (e.g. .AppleSystemUIFont, .SF NS)
        if (name.startsWith('.')) continue;
        families.add(name);
      }
      const sorted = [...families].sort((a, b) => a.localeCompare(b));
      const queried = sorted.filter(isFontAvailable).map(toFontInfo);
      // An empty answer is not an answer — fall through rather than cache an empty picker.
      if (queried.length > 0) {
        cachedFonts = queried;
        cachedAt = Date.now();
        return cachedFonts;
      }
    }
  } catch {
    // Permission denied or API unavailable
  }

  // Fallback: only include fonts that are actually installed
  cachedFonts = FALLBACK_FONTS.filter(isFontAvailable).map(toFontInfo);
  cachedAt = Date.now();
  return cachedFonts;
}

interface FontPickerProps {
  value: string;
  onChange: (family: string) => void;
  label: string;
  /** If true, only show monospace fonts */
  monoOnly?: boolean;
  /**
   * Test id for the trigger; the menu and each option derive from it.
   *
   * Passed in rather than derived from `label`, because two pickers sit in the same panel and a
   * reworded label would silently move the hook. The list renders in a PORTAL, so an option cannot
   * be scoped to the trigger by DOM ancestry — each one carries the trigger's own id, the way
   * `primitives/form/select` already names its options.
   */
  testId?: string;
}

export function FontPicker({
  value,
  onChange,
  label,
  monoOnly,
  testId
}: FontPickerProps): React.JSX.Element {
  const [fonts, setFonts] = useState<FontInfo[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadSystemFonts().then(setFonts);
  }, []);

  // Opening the picker is the moment a stale list would be noticed, so it is where the cache
  // gets a chance to expire — see the TTL on it.
  useEffect(() => {
    if (!isOpen) return;
    let live = true;
    loadSystemFonts().then((next) => {
      if (live) setFonts(next);
    });
    return () => {
      live = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
        setSearch('');
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setSearch('');
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && searchRef.current) {
      searchRef.current.focus();
    }
  }, [isOpen]);

  const filtered = useMemo(() => {
    let list = fonts;
    if (monoOnly) list = list.filter((f) => f.isMono);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((f) => f.family.toLowerCase().includes(q));
    }
    return list;
  }, [fonts, monoOnly, search]);

  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });

  useEffect(() => {
    if (!isOpen || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const dropdownH = 280;
    const top = spaceBelow > dropdownH ? rect.bottom + 2 : rect.top - dropdownH - 2;
    // The 8px clamp keeps the search box on screen when the flip above a high control runs out of
    // room.
    setPos({ top: Math.max(8, top), left: rect.left, width: Math.max(rect.width, 240) });
  }, [isOpen]);

  // Extract display name from font family string (first font in the stack)
  const displayValue = value.split(',')[0]!.replace(/['"]/g, '').trim() || 'Default';

  return (
    <div>
      <div
        className="text-10 font-medium mb-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {label}
      </div>
      <button
        type="button"
        ref={buttonRef}
        data-testid={testId}
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded border text-xs transition-colors text-left border-[var(--color-border-control)] bg-background-secondary text-foreground hover:border-border-hover"
        style={{ fontFamily: `"${displayValue}", sans-serif` }}
      >
        <span className="flex-1 truncate">{displayValue}</span>
        <MdExpandMore
          size={14}
          className="flex-shrink-0 transition-transform"
          style={{
            color: 'var(--color-foreground-tertiary)',
            transform: isOpen ? 'rotate(180deg)' : undefined
          }}
        />
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            // A portal is outside the panel's DOM. The attribute keeps Cmd+S the theme editor's
            // while the focus is in the list (`keybindingProvider.tsx`).
            data-kb-context="themeEditor"
            data-testid={testId ? `${testId}-menu` : undefined}
            className="fixed z-dropdown border rounded-lg overflow-hidden flex flex-col"
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: 280,
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)'
            }}
          >
            {/* Search */}
            <div className="p-1.5 border-b" style={{ borderColor: 'var(--color-border)' }}>
              <SearchInput
                ref={searchRef}
                variant="plain"
                aria-label="Search fonts"
                placeholder="Search fonts..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                // Inside the popover's own border, so the field is a fill rather than a second box.
                wrapperClassName="rounded bg-background-secondary"
              />
            </div>

            {/* Font list */}
            <div className="flex-1 overflow-y-auto p-1">
              {filtered.length === 0 && (
                <div
                  className="px-2.5 py-3 text-xs text-center"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  No fonts found
                </div>
              )}
              {filtered.map((font) => (
                <button
                  type="button"
                  key={font.family}
                  data-testid={testId ? `${testId}-option-${font.family}` : undefined}
                  onClick={() => {
                    onChange(font.family);
                    setIsOpen(false);
                    setSearch('');
                  }}
                  className={cn(
                    'w-full text-left px-2.5 py-1.5 rounded transition-colors flex items-center justify-between text-foreground',
                    // The selected row keeps its selection paint on hover.
                    displayValue === font.family ? 'bg-selection' : 'bg-transparent hover:bg-hover'
                  )}
                >
                  <span
                    className="truncate text-sm"
                    style={{ fontFamily: `"${font.family}", sans-serif` }}
                  >
                    {font.family}
                  </span>
                  {font.isMono && (
                    <span
                      className="ml-1.5 text-9 font-mono px-1 py-px rounded flex-shrink-0"
                      style={{
                        backgroundColor: 'var(--color-background-secondary)',
                        color: 'var(--color-foreground-tertiary)'
                      }}
                    >
                      mono
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
