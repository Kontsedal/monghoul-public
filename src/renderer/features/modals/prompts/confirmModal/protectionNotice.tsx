/**
 * What a confirmation draws when its target is write-protected, and how it marks identifiers in the
 * question, so the collection about to be dropped does not hide in grey prose. The strip names the
 * scope as labelled values; `markIdentifiers` turns every `"quoted"` run of a plain-string message
 * into a mono chip (every message quotes its identifiers, so one scanner covers all). JSX messages
 * pass through untouched.
 */
import type { ConfirmProtection } from '@renderer/platform/services';
import type React from 'react';
import { MdLock, MdWarningAmber } from 'react-icons/md';

/** One identifier, drawn the way the result views draw a value. */
function Identifier({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="font-mono text-13 px-1 py-px rounded"
      style={{
        color: 'var(--color-foreground)',
        backgroundColor: 'var(--color-background-tertiary)'
      }}
    >
      {children}
    </span>
  );
}

/**
 * Replace each `"…"` run in a message with an identifier chip, and drop the quotes.
 *
 * Returns the node unchanged when it is not a string, and when it holds no quoted run.
 */
export function markIdentifiers(message: React.ReactNode): React.ReactNode {
  if (typeof message !== 'string') return message;
  const parts = message.split(/"([^"]+)"/g);
  if (parts.length === 1) return message;
  // `split` with one capture group alternates text, capture, text, capture, …
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      // The index is the key because a run has no identity: the list is derived whole from the
      // message and never reordered.
      <Identifier key={i}>{part}</Identifier>
    ) : (
      part
    )
  );
}

function ScopeValue({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 min-w-0">
      <span
        className="text-10 uppercase shrink-0"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {label}
      </span>
      <span
        className="font-mono text-12 truncate"
        style={{ color: 'var(--color-foreground)' }}
        title={value}
      >
        {value}
      </span>
    </span>
  );
}

/**
 * The strip above a protected action's question.
 *
 * Warning rather than error: the action has not failed and is not refused. It is guarded, and the
 * button below is what lifts the guard.
 */
export function WriteProtectionNotice({ protection }: { protection: ConfirmProtection }) {
  const { connectionName, dbName, schemaName, collectionName, operations, statement, values } =
    protection;
  // A SQL write that can drop data is guarded the same way on a connection with no protection:
  // the same strip, with its own heading.
  const destructive = protection.kind === 'destructive';
  return (
    <div
      data-testid="write-protection-notice"
      className="rounded-md border px-2.5 py-2 flex flex-col gap-1.5"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-warning) 10%, transparent)',
        borderColor: 'color-mix(in srgb, var(--color-warning) 40%, transparent)'
      }}
    >
      <span
        className="flex items-center gap-1.5 text-12 font-medium"
        style={{ color: 'var(--color-warning)' }}
      >
        {destructive ? <MdWarningAmber size={13} /> : <MdLock size={13} />}
        {destructive ? 'Destructive write' : 'Write-protected'}
      </span>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
        <ScopeValue label="connection" value={connectionName} />
        <ScopeValue label="database" value={dbName} />
        {schemaName && <ScopeValue label="schema" value={schemaName} />}
        {collectionName && <ScopeValue label="collection" value={collectionName} />}
      </div>
      {operations && operations.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-1 min-w-0">
          <span className="text-10 uppercase" style={{ color: 'var(--color-foreground-tertiary)' }}>
            writes
          </span>
          {operations.map((op) => (
            <span
              key={op}
              className="font-mono text-11 px-1 py-px rounded"
              style={{
                color: 'var(--color-warning)',
                backgroundColor: 'color-mix(in srgb, var(--color-warning) 16%, transparent)'
              }}
            >
              {op}
            </span>
          ))}
        </div>
      )}
      {statement && (
        <pre
          data-testid="write-protection-statement"
          className="m-0 max-h-32 overflow-auto rounded border px-2 py-1 font-mono text-11 whitespace-pre-wrap break-words"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-foreground)' }}
        >
          {statement}
        </pre>
      )}
      {values && values.length > 0 && (
        <dl
          data-testid="write-protection-values"
          className="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 px-2 font-mono text-11"
        >
          {values.map((value) => (
            <div key={value.label} className="contents">
              <dt style={{ color: 'var(--color-foreground-secondary)' }}>{value.label}</dt>
              <dd
                className="m-0 min-w-0 truncate"
                title={value.text ?? 'NULL'}
                style={{
                  color:
                    value.text === null
                      ? 'var(--color-foreground-tertiary)'
                      : 'var(--color-foreground)'
                }}
              >
                {value.text ?? 'NULL'}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
