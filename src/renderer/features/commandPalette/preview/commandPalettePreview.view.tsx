/**
 * The palette's preview pane: one renderer for all seven result types (`PalettePreview` is one
 * shape; see `features/commandPalette/preview/commandPalette.preview.ts`). Nothing it draws was fetched for
 * it, so it updates on every arrow key with no delay. Not Monaco: an editor model per keypress is
 * too costly for forty read-only lines, and a `<pre>` with line numbers carries the one highlight
 * that helps, the search match.
 */
import type { PalettePreview } from '@renderer/features/commandPalette/commandPalette.types';
import { memo } from 'react';

type CommandPalettePreviewProps = {
  preview: PalettePreview | null;
  /** The current search term, highlighted wherever it appears in the code. */
  search: string;
};

export const CommandPalettePreview = memo(function CommandPalettePreview({
  preview,
  search
}: CommandPalettePreviewProps) {
  if (!preview) {
    return (
      <aside className="command-palette-preview" aria-label="Preview">
        <div className="command-palette-preview-empty">Nothing selected</div>
      </aside>
    );
  }

  return (
    <aside className="command-palette-preview" aria-label="Preview">
      <div className="command-palette-preview-header">
        <div className="command-palette-preview-title">
          {preview.accentColor && (
            <span
              className="command-palette-preview-dot"
              style={{ backgroundColor: preview.accentColor }}
            />
          )}
          <span className="command-palette-preview-name">{preview.title}</span>
          {preview.badge && <span className="command-palette-preview-badge">{preview.badge}</span>}
        </div>
        {preview.subtitle && (
          <div className="command-palette-preview-subtitle">{preview.subtitle}</div>
        )}
      </div>

      <div className="command-palette-preview-body">
        {preview.description && (
          <p className="command-palette-preview-description">{preview.description}</p>
        )}

        {preview.stats && preview.stats.length > 0 && (
          <div className="command-palette-preview-stats">
            {preview.stats.map((stat) => (
              <div key={stat.label} className="command-palette-preview-stat">
                <span className="command-palette-preview-stat-label">{stat.label}</span>
                <span className="command-palette-preview-stat-value">{stat.value}</span>
              </div>
            ))}
          </div>
        )}

        {preview.code && <CodeBlock text={preview.code.text} search={search} />}
        {preview.code?.truncated && (
          <div className="command-palette-preview-cut" data-testid="command-palette-preview-cut">
            Only the start is shown. Copy takes the full text.
          </div>
        )}

        {preview.sections?.map((section) => (
          <section key={section.label} className="command-palette-preview-section">
            <h3 className="command-palette-preview-section-label">{section.label}</h3>
            <div
              className={
                section.prose
                  ? 'command-palette-preview-lines command-palette-preview-lines--prose'
                  : 'command-palette-preview-lines'
              }
            >
              {section.lines.map((line, index) => (
                // Keyed by position: these are display-only strings and a section can legitimately
                // repeat one (two indexes over the same field), so the value is not an identity.
                // The title gives back a line that its ellipsis cuts.
                <div
                  key={`${section.label}-${index}`}
                  className="command-palette-preview-line"
                  title={line}
                >
                  {line}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      {preview.footnote && (
        <div className="command-palette-preview-footnote">{preview.footnote}</div>
      )}
    </aside>
  );
});

/**
 * Read-only code with line numbers and the search term marked.
 *
 * The match highlight is the whole point: with three tabs called `shop:orders` on screen, what
 * tells them apart is seeing WHICH one contains the `$lookup` you typed. Keyword colouring would
 * tell you nothing you did not already know.
 */
const CodeBlock = memo(function CodeBlock({ text, search }: { text: string; search: string }) {
  const lines = text.split('\n');
  return (
    <pre className="command-palette-preview-code">
      {lines.map((line, index) => (
        <span
          // Keyed by position: a code listing IS positional — line 12 is line 12 — and two lines
          // are routinely identical.
          key={`line-${index}`}
          className="command-palette-preview-code-line"
          data-line={index + 1}
        >
          {markMatches(line, search)}
        </span>
      ))}
    </pre>
  );
});

/** Every case-insensitive occurrence of `search` in one line, wrapped in a highlight span. */
function markMatches(line: string, search: string) {
  const needle = search.trim().toLowerCase();
  if (!needle) return line || ' ';
  const haystack = line.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let found = haystack.indexOf(needle);
  while (found !== -1) {
    if (found > cursor) parts.push(line.slice(cursor, found));
    parts.push(
      <mark key={`m${found}`} className="command-palette-preview-mark">
        {line.slice(found, found + needle.length)}
      </mark>
    );
    cursor = found + needle.length;
    found = haystack.indexOf(needle, cursor);
  }
  if (parts.length === 0) return line || ' ';
  if (cursor < line.length) parts.push(line.slice(cursor));
  return parts;
}
