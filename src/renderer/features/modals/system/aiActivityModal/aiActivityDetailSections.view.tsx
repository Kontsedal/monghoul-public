/** The blocks of the AI Activity detail: the error, the approval, the operation and the arguments. */
import type { MCPActivityListRow } from '@renderer/data/queries/mcp';
import {
  APPROVAL_DECISION_COLOR,
  approvalChipLabel
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import { formatDateTime } from '@renderer/utils/formatters';
import { MdContentCopy } from 'react-icons/md';

export function ErrorSection({
  error,
  outcome
}: {
  error: string;
  outcome: MCPActivityListRow['outcome'];
}) {
  return (
    <div>
      <h4 className="text-10 font-mono uppercase mb-1.5" style={{ color: 'var(--color-error)' }}>
        {/* An unknown outcome is no error: the write may have committed. */}
        {outcome === 'denied_scope'
          ? 'Refused'
          : outcome === 'unknown'
            ? 'Outcome unknown'
            : 'Error'}
      </h4>
      <pre
        className="p-2.5 rounded text-xs overflow-x-auto border whitespace-pre-wrap break-words"
        style={{
          backgroundColor:
            'color-mix(in srgb, var(--color-error) 8%, var(--color-background-secondary))',
          borderColor: 'color-mix(in srgb, var(--color-error) 30%, var(--color-border))',
          color: 'var(--color-error)'
        }}
      >
        {error}
      </pre>
    </div>
  );
}

export function ApprovalSection({
  entry,
  decision
}: {
  entry: MCPActivityListRow;
  decision: NonNullable<MCPActivityListRow['approvalDecision']>;
}) {
  return (
    <div data-testid="logs-ai-approval">
      <h4
        className="text-10 font-mono uppercase mb-1.5"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        Approval
      </h4>
      <div
        className="rounded border px-2.5 py-2 text-11 flex items-center gap-3"
        style={{
          backgroundColor: 'var(--color-background-secondary)',
          borderColor: 'var(--color-border)'
        }}
      >
        <span style={{ color: APPROVAL_DECISION_COLOR[decision] }}>
          {approvalChipLabel(decision, entry.approvalLatencyMs)}
        </span>
        {entry.approvalDecidedAt !== undefined && (
          <span style={{ color: 'var(--color-foreground-tertiary)' }}>
            {formatDateTime(new Date(entry.approvalDecidedAt).toISOString())}
          </span>
        )}
        {/* The code the user changed in the review tab before approving is what ran. */}
        {entry.modifiedByUser === true && (
          <span data-testid="logs-ai-modified">Edited by you before it ran</span>
        )}
      </div>
    </div>
  );
}

/**
 * The operation the call named or ran: what an assistant polls, and what the operation log row
 * carries.
 */
export function OperationSection({ entry }: { entry: MCPActivityListRow }) {
  return (
    <div data-testid="logs-ai-operation">
      <h4
        className="text-10 font-mono uppercase mb-1.5"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        Operation
      </h4>
      <span className="font-mono text-11 break-all select-text">{entry.operationId}</span>
      {/* The two fingerprints, from the by-id read: what the assistant
          sent and what the user approved. They differ in encoding, so the pane shows
          both and compares neither; the edit line above says whether the user edited. */}
      {(entry.submittedDigest || entry.executedDigest) && (
        <dl
          className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-11"
          data-testid="logs-ai-digests"
        >
          {entry.submittedDigest && (
            <>
              <dt style={{ color: 'var(--color-foreground-secondary)' }}>Submitted</dt>
              <dd className="font-mono break-all select-text">{entry.submittedDigest}</dd>
            </>
          )}
          {entry.executedDigest && (
            <>
              <dt style={{ color: 'var(--color-foreground-secondary)' }}>Approved</dt>
              <dd className="font-mono break-all select-text">{entry.executedDigest}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

/**
 * An argument value as the table shows it.
 *
 * A summary value is often a SHAPE string the sidecar wrote (`object(3 keys)`), and a target
 * identifier is the real thing — a database name, a tab id, a line of query code. Neither is
 * re-formatted here: a shape string reworded is a lie about what was recorded, and an identifier
 * reformatted is an identifier that no longer matches what the user would search for.
 */
function renderValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  return JSON.stringify(value);
}

/** The argument table. Its copy button copies the whole summary, the query included. */
export function ArgumentsSection({
  argEntries,
  argsSummary,
  onCopy
}: {
  argEntries: [string, unknown][];
  argsSummary: MCPActivityListRow['argsSummary'];
  onCopy: (code: string) => void;
}) {
  return (
    <div>
      <div className="flex items-center gap-1 mb-1.5">
        <h4
          className="text-10 font-mono uppercase"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          Arguments
        </h4>
        <button
          type="button"
          onClick={() => onCopy(JSON.stringify(argsSummary, null, 2))}
          className="p-0.5 rounded transition-colors text-foreground-tertiary hover:text-foreground-secondary"
          title="Copy to clipboard"
          aria-label="Copy the recorded arguments to clipboard"
        >
          <MdContentCopy size={12} />
        </button>
      </div>
      <div
        className="rounded border overflow-hidden"
        style={{ borderColor: 'var(--color-border)' }}
        data-testid="logs-ai-args"
      >
        {argEntries.map(([key, value], index) => (
          <div
            key={key}
            className="flex items-start gap-3 px-2.5 py-1.5 text-11"
            style={{
              backgroundColor: 'var(--color-background-secondary)',
              borderTop: index > 0 ? '1px solid var(--color-border)' : 'none'
            }}
          >
            <span
              className="font-mono shrink-0 w-32 truncate"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              title={key}
            >
              {key}
            </span>
            <span
              className="font-mono flex-1 min-w-0 break-all whitespace-pre-wrap"
              style={{ color: 'var(--color-foreground)' }}
            >
              {renderValue(value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
