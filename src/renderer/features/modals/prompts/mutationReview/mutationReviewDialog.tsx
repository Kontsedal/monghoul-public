/**
 * The body of the grid batch's review, loaded only while a review is open (`index.tsx`).
 *
 * - One line names the table, database and connection; a second says how it runs ("4 changes in one
 *   transaction", or ClickHouse's stages); a third counts the kinds.
 * - The batch is one table as the grid showed it (`reviewDiffTable.tsx`): a delete is a grey row,
 *   an update's changed cell shows the old value small above the new one, an insert lists its
 *   values.
 * - ClickHouse's consequences are one `AlertBox`. The words follow the engine (`reviewWords.ts`),
 *   so MongoDB uses the same dialog.
 * - The SQL and its typed parameters fold under one disclosure, each statement with Copy.
 * - The footer says until when the review is valid; after that Apply becomes Review again.
 *
 * Enter on Apply applies; Escape and Back keep the draft. A json or jsonb update has Show Diff,
 * which opens the Document Diff window over the review.
 */

import { DocumentDiffModal } from '@renderer/features/modals/query/documentDiffModal';
import type { JsonValueDiff } from '@renderer/features/sqlQuery/edit/providerJsonDiff';
import { toastService } from '@renderer/platform/services';
import type {
  MutationReviewChange,
  MutationReviewChoice,
  MutationReviewStatement,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal, ModalSettingsProvider } from '@renderer/workspace/modals/modalSystem';
import type React from 'react';
import { useEffect, useState } from 'react';
import { MdCode, MdContentCopy } from 'react-icons/md';
import { ReviewDiffTable } from './reviewDiffTable';
import { type ReviewWords, reviewWords } from './reviewWords';

const countText = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const GROUP_VERB: Record<MutationReviewChange['kind'], string> = {
  delete: 'Delete',
  update: 'Update',
  insert: 'Insert'
};

/** A ClickHouse table over 10 GiB. */
const LARGE_TABLE_TEXT =
  'This table holds more than 10 GiB. ClickHouse rewrites every data part that holds a changed row, so the changes can take long and use disk space.';

/**
 * A ClickHouse table whose row policies the server user cannot read: a policy can hide a
 * row that has the key of a change, and the change reaches it too.
 */
const ROW_POLICY_UNREAD_TEXT =
  'Monghoul could not read the row policies of this table. A row policy can hide rows from you, and a change reaches the hidden rows that have its key too.';

/** A clock time in the user's locale, "14:32". */
function clockOf(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Copy a statement as it runs, with the toasts every Copy in the app gives. */
function copyStatement(sql: string): void {
  void navigator.clipboard
    .writeText(sql)
    .then(() => toastService.success('Copied to clipboard'))
    .catch(() => toastService.error('Failed to copy to clipboard'));
}

function Statements({
  statements,
  stages,
  words
}: {
  statements: MutationReviewStatement[];
  /** Each statement is a stage that commits on its own (ClickHouse): its head names it. */
  stages: boolean;
  words: ReviewWords;
}) {
  const unit = stages ? words.unit : 'statement';
  const Unit = `${unit[0]!.toUpperCase()}${unit.slice(1)}`;
  return (
    // Each statement and its parameters are one block, so four statements do not read as one
    // wall of SQL.
    <ol className="m-0 p-0 list-none flex flex-col gap-3">
      {statements.map((statement, index) => (
        <li
          // The statements keep their run order, and a statement has no ID of its own.
          key={index}
          className="flex flex-col rounded border overflow-hidden"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <div
            className="flex items-center gap-2 pl-2 pr-1 py-0.5 border-b text-10 font-mono uppercase text-foreground-secondary"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <span data-testid={stages ? `review-stage ${index}` : undefined}>
              {Unit} {index + 1} of {statements.length}: {GROUP_VERB[statement.kind]}{' '}
              {countText(statement.changeCount, words.item, words.items)}
            </span>
            <span className="flex-1" />
            <Button
              variant="ghost"
              size="2xs"
              // The statement exactly as it runs: nothing in the review rewrites it.
              onClick={() => copyStatement(statement.sql)}
              aria-label={`Copy ${unit} ${index + 1}`}
              title="Copy the statement as it runs"
              data-testid={`review-copy ${index}`}
            >
              <MdContentCopy size={11} />
              Copy
            </Button>
          </div>
          <pre
            className="m-0 whitespace-pre-wrap break-words px-2 py-1.5 text-11 font-mono"
            style={{ backgroundColor: 'var(--color-background-tertiary)' }}
            data-testid={`review-sql ${index}`}
          >
            {statement.sql}
          </pre>
          {statement.parameters.length > 0 && (
            <table
              className="m-0 self-start border-t text-11 font-mono text-foreground-secondary"
              style={{ borderColor: 'var(--color-border)' }}
              data-testid={`review-parameters ${index}`}
            >
              <thead className="sr-only">
                <tr>
                  <th>Parameter</th>
                  <th>Type</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {statement.parameters.map((p) => (
                  <tr key={p.index}>
                    <td className="pl-2 pr-3 py-px align-top">${p.index}</td>
                    <td className="pr-3 py-px align-top">{p.type}</td>
                    <td className="pr-2 py-px align-top break-all text-foreground">
                      {p.version ? (
                        <span className="italic text-foreground-secondary">row version</span>
                      ) : p.text === null ? (
                        <span className="italic text-foreground-secondary">NULL</span>
                      ) : (
                        JSON.stringify(p.text)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </li>
      ))}
    </ol>
  );
}

export function MutationReviewDialog({
  view,
  updating = false,
  onSettle
}: {
  view: MutationReviewView;
  /**
   * A Discard or a Review again was answered, and the caller prepares the batch again. The dialog
   * stays where it is; Apply and Discard wait for the new batch, and Back still closes it.
   */
  updating?: boolean;
  onSettle: (choice: MutationReviewChoice) => void;
}): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  // The Document Diff window of a JSON cell's edit, while it is open.
  const [diff, setDiff] = useState<JsonValueDiff | null>(null);

  // One clock for the open review: Apply turns into Review again when the preview ends.
  useEffect(() => {
    if (view.expiresAt === undefined) return;
    const left = view.expiresAt - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left + 50);
    return () => clearTimeout(timer);
  }, [view]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // The Document Diff window over the review takes Escape first: it closes, the review stays.
      if (e.key !== 'Escape' || diff !== null) return;
      e.preventDefault();
      e.stopPropagation();
      onSettle('back');
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onSettle, diff]);

  const expired = view.expiresAt !== undefined && now >= view.expiresAt;
  const total = view.changes.length;
  const statements = view.statements.length;
  const stages = !view.transaction;
  const words = reviewWords(view.providerId);
  const box = words.noTransaction;
  const { deletes, updates, inserts } = view.counts;
  const touchesLoadedRows = view.changes.some((change) => change.kind !== 'insert');
  return (
    <>
      <Modal
        title="Review Changes"
        size="lg"
        layer="top"
        onClose={() => onSettle('back')}
        data-testid="mutation-review"
      >
        <ModalContent>
          <div className="flex flex-col gap-0.5 text-xs" data-testid="review-summary">
            <p className="m-0 text-foreground-secondary">
              <span className="font-mono font-medium text-foreground">{view.relation}</span> in{' '}
              <span className="font-mono text-foreground">{view.database}</span> on{' '}
              {view.connectionName}
            </p>
            <p className="m-0 text-foreground-secondary" data-testid="review-execution">
              {stages
                ? `${countText(total, 'change', 'changes')} in ${countText(statements, words.unit, words.units)}`
                : `${countText(total, 'change', 'changes')} in one transaction. Triggers or foreign keys can change other rows`}
              . Nothing is written until you apply.
            </p>
          </div>
          {stages && (
            <div data-testid="review-no-transaction">
              <AlertBox variant="warning" title={box.title}>
                <ul className="m-0 pl-4 list-disc flex flex-col gap-0.5">
                  <li>{box.first}</li>
                  {touchesLoadedRows && box.race && <li data-testid="review-race">{box.race}</li>}
                  {view.largeTable && <li data-testid="review-large-table">{LARGE_TABLE_TEXT}</li>}
                  {view.rowPolicyUnread && (
                    <li data-testid="review-row-policy">{ROW_POLICY_UNREAD_TEXT}</li>
                  )}
                </ul>
                <Disclosure summary="How Monghoul checks" variant="heading" className="mt-1.5">
                  <p className="m-0" data-testid="review-check">
                    {box.check}
                  </p>
                </Disclosure>
              </AlertBox>
            </div>
          )}
          {/* It appears while the dialog is open, so a screen reader hears it. */}
          {expired && (
            <div role="alert">
              <AlertBox variant="warning">
                This review expired. Review the changes again to apply them.
              </AlertBox>
            </div>
          )}
          {/* The kinds counted once, then the batch as one table. */}
          <p className="m-0 text-xs text-foreground-secondary" data-testid="review-counts">
            {[
              deletes > 0 ? countText(deletes, 'delete', 'deletes') : '',
              updates > 0 ? countText(updates, 'update', 'updates') : '',
              inserts > 0 ? countText(inserts, 'insert', 'inserts') : ''
            ]
              .filter(Boolean)
              .join(' · ')}
            {deletes > 0 && (
              <span className="text-foreground-tertiary">
                {' '}
                · a deleted {words.item} shows its values from the loaded result
              </span>
            )}
          </p>
          <ReviewDiffTable
            view={view}
            itemHeading={words.itemHeading}
            onDiff={setDiff}
            onDiscard={(changeIndex) => onSettle({ discard: changeIndex })}
            discardDisabled={updating}
          />
          <Disclosure
            summary={
              stages
                ? `${words.code} (${countText(statements, words.unit, words.units)})`
                : `SQL and parameters (${countText(statements, 'statement', 'statements')})`
            }
            icon={MdCode}
          >
            <Statements statements={view.statements} stages={stages} words={words} />
          </Disclosure>
        </ModalContent>
        <ModalFooter
          onCancel={() => onSettle('back')}
          cancelLabel="Back"
          leftContent={
            expired || view.expiresAt === undefined ? undefined : (
              <span className="text-xs text-foreground-secondary" data-testid="review-valid-until">
                Valid until {clockOf(view.expiresAt)}
              </span>
            )
          }
        >
          <Button
            variant="primary"
            size="sm"
            onClick={() => onSettle(expired ? 'again' : 'apply')}
            disabled={updating}
            aria-busy={updating || undefined}
            data-testid="review-apply"
            autoFocus
          >
            {updating
              ? 'Updating...'
              : expired
                ? 'Review again'
                : `Apply ${countText(total, 'change', 'changes')}`}
          </Button>
        </ModalFooter>
      </Modal>
      {/* A sibling, not a child: the review's backdrop blur would hold a fixed child inside it. On
        the review's layer, and drawn after it, so it is on top. */}
      {diff && (
        <ModalSettingsProvider id="document-diff" onClose={() => setDiff(null)} layer="top">
          <DocumentDiffModal {...diff} />
        </ModalSettingsProvider>
      )}
    </>
  );
}
