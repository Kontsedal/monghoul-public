import {
  commandParts,
  type ShellToken
} from '@renderer/results/views/explainView/planModel/planPanel';
import type React from 'react';
import { MdContentCopy } from 'react-icons/md';

/** The result viewer's JSON colours, by a shell token's kind: the app's syntax colours. */
const TOKEN_COLOR: Record<ShellToken['kind'], string> = {
  key: 'var(--color-section-resultViewer-jsonKeyColor)',
  string: 'var(--color-section-resultViewer-jsonStringColor)',
  number: 'var(--color-section-resultViewer-jsonNumberColor)',
  boolean: 'var(--color-section-resultViewer-jsonBooleanColor)',
  null: 'var(--color-section-resultViewer-jsonNullColor)',
  punct: 'var(--color-foreground-secondary)'
};

/** A text with a break chance after each character of `marks`. Copy gives the text as it is. */
function withBreaks(text: string, marks: RegExp): React.ReactNode[] {
  return text.split(marks).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

/**
 * A command's text with its breaks: the call's head breaks after `.` and `(`, and the
 * object argument is one inline block, so it moves whole to the next line when it fits there and
 * wraps after its commas only when it is longer than a line. Other text breaks after `.`, `(` and
 * `,`.
 */
function commandText(text: string): React.ReactNode {
  const parts = commandParts(text);
  if (!parts) return withBreaks(text, /(?<=[.(,])/);
  return (
    <>
      {withBreaks(parts.head, /(?<=[.(])/)}
      {/* The closing parenthesis stays with the argument, never alone on a line. */}
      <span className="inline-block max-w-full">
        {withBreaks(parts.arg, /(?<=,)/)}
        {parts.tail}
      </span>
    </>
  );
}

/**
 * The panel's one code style: a quiet block a step above the panel's ground, mono
 * 11 px, wrapped at a space first, with a copy button that shows on hover and on focus. A MongoDB
 * condition comes as shell tokens in the result viewer's colours; a SQL condition and a command
 * keep their text.
 */
export function PlanCode({
  text,
  lines,
  label,
  onCopy
}: {
  /** The text Copy gives. */
  text: string;
  /** The text as coloured shell tokens, one array a line; none draws `text` as it is. */
  lines?: readonly ShellToken[][] | undefined;
  /** What the block holds, for the copy button's name: "Copy Filter". */
  label: string;
  onCopy: (text: string) => void;
}) {
  return (
    <div
      className="group relative rounded px-2.5 py-2 min-w-0"
      // A ground a step above the panel's, whichever ground the panel sits on: a query tab's is the
      // background token and a SQL tab's the secondary one, where that token would draw no block.
      style={{ backgroundColor: 'color-mix(in srgb, var(--color-foreground) 5%, transparent)' }}
    >
      <pre
        className="text-11 font-mono whitespace-pre-wrap wrap-anywhere pr-6"
        style={{ color: 'var(--color-foreground)' }}
        data-testid="plan-code"
      >
        {lines
          ? lines.map((line, i) => (
              <span key={i} className="block">
                {line.map((token, j) => (
                  <span key={j} style={{ color: TOKEN_COLOR[token.kind] }}>
                    {token.text}
                  </span>
                ))}
              </span>
            ))
          : commandText(text)}
      </pre>
      <button
        type="button"
        className="absolute top-1.5 right-1.5 flex items-center justify-center w-5 h-5 rounded-sm opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-hover outline-none focus-visible:ring-1 focus-visible:ring-border-focus"
        style={{ color: 'var(--color-foreground-secondary)' }}
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        onClick={() => onCopy(text)}
      >
        <MdContentCopy size={12} aria-hidden />
      </button>
    </div>
  );
}
