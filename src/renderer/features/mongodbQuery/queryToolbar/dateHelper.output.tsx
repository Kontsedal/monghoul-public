/**
 * The date helper's Output panel: the generated expression, coloured with the same tokens as the
 * tree and table (`jsonKeyColor`, `jsonStringColor`, the `date` type colour) so a theme's JSON
 * colours apply, and a second line in words. The expression is UTC (what MongoDB stores) while the
 * user picked a wall-clock time in a chosen zone, so the words make it checkable at a glance
 * (`formatInTimezone`).
 */
import { cn } from '@renderer/utils/cn';
import { memo } from 'react';
import { MdCheck, MdContentCopy } from 'react-icons/md';

type TokenKind = 'comment' | 'string' | 'fn' | 'key' | 'punct';

interface Token {
  text: string;
  kind: TokenKind;
}

/**
 * Split the generated expression into typed runs.
 *
 * The grammar is closed: `outputCode` produces a `//` or `--` placeholder, a `new Date('…')` or
 * `ISODate('…')` call or a SQL engine's literal or call (`TIMESTAMPTZ '…'`, `DATE '…'`,
 * `to_timestamp(…)`, `toDateTime64(…)`, `toDate(…)`, `toDate32(…)`, `toDateTime(…)`,
 * `fromUnixTimestamp64Milli(…)`), or a range of those
 * under `$gte` and `$lte` or a `column_name` condition. So this is a scanner over literal shapes
 * rather than a parser, and anything it does not recognise stays punctuation.
 */
export function tokenizeDateCode(code: string): Token[] {
  const pattern =
    /(\/\/[^\n]*|--[^\n]*)|('[^']*')|(new Date|ISODate|TIMESTAMPTZ|\bDATE\b|to_timestamp|toDateTime64|toDateTime|toDate32|toDate|fromUnixTimestamp64Milli)|(\$[a-zA-Z]+|column_name|\bAND\b)/g;
  const tokens: Token[] = [];
  let last = 0;

  for (const m of code.matchAll(pattern)) {
    const at = m.index;
    if (at > last) tokens.push({ text: code.slice(last, at), kind: 'punct' });
    const kind: TokenKind = m[1] ? 'comment' : m[2] ? 'string' : m[3] ? 'fn' : 'key';
    tokens.push({ text: m[0], kind });
    last = at + m[0].length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last), kind: 'punct' });
  return tokens;
}

const TOKEN_COLOR: Record<TokenKind, string> = {
  comment: 'var(--color-foreground-tertiary)',
  string: 'var(--color-section-resultViewer-jsonStringColor)',
  fn: 'var(--color-mongo-type-date, var(--color-foreground))',
  key: 'var(--color-section-resultViewer-jsonKeyColor)',
  punct: 'var(--color-foreground-tertiary)'
};

export const DateOutputPanel = memo(function DateOutputPanel({
  code,
  summary,
  span,
  note,
  copied,
  onCopy
}: {
  code: string;
  /** The same instant in the chosen zone, in words. `null` when nothing is picked. */
  summary: string | null;
  /** How long a range lasts. `null` in single mode and on an incomplete range. */
  span: string | null;
  /** How the server compares the chosen format, such as a ClickHouse Date. `null` for none. */
  note: string | null;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div
      className="rounded-lg overflow-hidden border"
      style={{ borderColor: 'var(--color-border)' }}
    >
      <div
        className="flex items-center justify-between px-2.5 py-1"
        style={{ backgroundColor: 'var(--color-background-secondary)' }}
      >
        <span
          className="text-10 font-mono uppercase"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Output
        </span>
        <button
          type="button"
          onClick={onCopy}
          className={cn(
            'flex items-center gap-1 px-1.5 py-0.5 rounded text-10 font-medium transition-colors bg-transparent',
            copied
              ? 'text-success'
              : 'text-foreground-tertiary hover:text-foreground hover:bg-hover'
          )}
        >
          {copied ? <MdCheck size={12} /> : <MdContentCopy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre
        data-testid="date-helper-output"
        className="px-2.5 py-2 text-11 leading-relaxed overflow-x-auto whitespace-pre font-mono select-all"
        style={{ backgroundColor: 'var(--color-background)' }}
      >
        {tokenizeDateCode(code).map((t, i) => (
          // The index is the key because a token has no identity of its own: the list is
          // regenerated whole on every change and never reordered.
          <span
            key={i}
            style={{
              color: TOKEN_COLOR[t.kind],
              fontStyle: t.kind === 'comment' ? 'italic' : undefined
            }}
          >
            {t.text}
          </span>
        ))}
      </pre>
      {summary && (
        <div
          className="flex items-center gap-2 px-2.5 py-1 border-t"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <span
            data-testid="date-helper-summary"
            className="text-10 truncate"
            style={{ color: 'var(--color-foreground-secondary)' }}
            title={summary}
          >
            {summary}
          </span>
          {span && (
            <>
              <div className="flex-1" />
              <span
                className="text-10 font-mono whitespace-nowrap"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                {span}
              </span>
            </>
          )}
        </div>
      )}
      {note && (
        <div
          data-testid="date-helper-note"
          className="px-2.5 py-1 border-t text-10"
          style={{
            borderColor: 'var(--color-border)',
            color: 'var(--color-foreground-secondary)'
          }}
        >
          {note}
        </div>
      )}
    </div>
  );
});
