/**
 * The SQL grid's edit parts around the grid. A cell or a JSON node edits in the anchored editor's
 * layer over the grid (`providerCellEditor.tsx`).
 *
 * - `ProviderAddRow`: the Add row panel over the result, built from the same `EditInputs`, which
 *   the result's menus open with Insert Row, as MongoDB's open Insert Document.
 * - `DraftStrip`: the pending count, the new rows, the stale state, Copy draft and Discard, in
 *   the band every engine's draft draws (`pendingChangesStrip.tsx`). With
 *   Stage edits off the committed line of a direct change of one cell offers Undo
 *   (`providerQuery.direct.ts`), and the Add row panel's button inserts the row at once.
 */
import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { ProviderDirect } from '@renderer/features/sqlQuery/edit/providerQuery.direct';
import type {
  AddRowField,
  ProviderEdit
} from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import { inputTypeOf } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import type { ProviderMutation } from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import {
  BUSY_DRAFT_TEXT,
  STALE_DRAFT_TEXT
} from '@renderer/features/sqlQuery/edit/providerQuery.mutation';
import type { ProviderReview } from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { Button } from '@renderer/primitives/form/button';
import { EditInputs } from '@renderer/results/components/edit/editInputs';
import type React from 'react';
import { STAGE_WORD } from '../edit/editLayerParts';
import { OutcomeStrip } from '../edit/outcomeStrip';
import { PendingChangesStrip } from '../edit/pendingChangesStrip';
import { ChangeOutcomeList } from '../edit/providerChangeOutcomes';
import {
  INPUT_TYPE,
  inputValue,
  KIND_OF,
  sqlTypeOptions,
  textOf,
  valueInputOf
} from '../edit/sqlEditTypes';
import { ResultStrip } from './resultStrip';

function AddRowFieldInput({
  edit,
  entry,
  small,
  focus
}: {
  edit: ProviderEdit;
  entry: AddRowField;
  small: boolean;
  focus: boolean;
}): React.JSX.Element {
  const { field, isBoolean } = entry;
  const { valueType, codec } = valueInputOf(inputTypeOf(field), isBoolean);
  return (
    <div className="flex items-center gap-1.5 min-w-0" data-testid={`add-row-field ${field.name}`}>
      <span
        className="text-10 w-32 shrink-0 truncate"
        style={{ color: 'var(--color-foreground-secondary)' }}
        title={`${field.name} · ${field.type}${field.required ? ' · required' : ''}`}
      >
        {field.name}
        {field.required ? ' *' : ''}
      </span>
      <EditInputs
        currentType={entry.kind === 'value' ? valueType : INPUT_TYPE[entry.kind]}
        value={inputValue(entry.kind === 'value' && isBoolean ? 'boolean' : entry.kind, entry.text)}
        isSmall={small}
        typeOptions={sqlTypeOptions(field.type, valueType, field.hasDefault)}
        {...(field.enumLabels ? { enumValues: field.enumLabels } : {})}
        {...(codec ? { dateCodec: codec } : {})}
        autoFocus={focus}
        onTypeChange={(next) =>
          edit.setField(field.fieldId, {
            kind: KIND_OF[next] === 'boolean' ? 'value' : (KIND_OF[next] ?? 'value')
          })
        }
        onValueChange={(value) => edit.setField(field.fieldId, { text: textOf(value) })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') edit.stageRow();
          if (e.key === 'Escape') edit.cancelAddRow();
        }}
      />
    </div>
  );
}

function AddRowPanel({ edit, small }: { edit: ProviderEdit; small: boolean }) {
  const form = useValue(edit.addRowForm);
  // With Stage edits off the row is written at once: the button says what it does.
  const writes = useValue(edit.commit ?? STAGE_WORD) === 'Save';
  if (!form) return null;
  // The first required field takes the focus; else the first field.
  const focusId =
    form.fields.find((f) => f.field.required)?.field.fieldId ?? form.fields[0]?.field.fieldId;
  return (
    <div
      className="absolute top-0 left-0 right-0 z-20 border-b max-h-full overflow-auto"
      style={{
        backgroundColor: 'var(--color-section-resultViewer-editingOverlayBackground)',
        borderColor: 'var(--color-section-resultViewer-editingInputBorder)'
      }}
      role="dialog"
      aria-label="Add row"
      data-testid="add-row-panel"
    >
      <div className={`flex flex-col ${small ? 'gap-1 px-1.5 py-1' : 'gap-1.5 px-3 py-2'}`}>
        <span className="text-10 font-semibold" style={{ color: 'var(--color-foreground)' }}>
          New row
        </span>
        {form.fields.length === 0 && (
          <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Every column takes its default.
          </span>
        )}
        {form.fields.map((entry) => (
          <AddRowFieldInput
            key={entry.field.fieldId}
            edit={edit}
            entry={entry}
            small={small}
            focus={entry.field.fieldId === focusId}
          />
        ))}
        {form.error && (
          <span className="text-10" style={{ color: 'var(--color-error)' }} role="alert">
            {form.error}
          </span>
        )}
        <div className="flex items-center gap-1 justify-end">
          <Button size="sm" variant="ghost" onClick={() => edit.cancelAddRow()}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => edit.stageRow()}
            data-testid="add-row-stage"
          >
            {writes ? 'Insert row' : 'Stage row'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The Add row panel over the result, in the frame's overlay slot. */
export function ProviderAddRow({ edit, small }: { edit: ProviderEdit; small: boolean }) {
  return <AddRowPanel edit={edit} small={small} />;
}

/**
 * The last apply's outcome over the grid. It is the one place that says it: no toast repeats it.
 * A ClickHouse batch that ended in part lists each change under it, and a committed one adds the
 * server's notices, such as the race.
 */
function OutcomeLine({
  review,
  direct,
  onReload
}: {
  review: ProviderReview;
  direct?: ProviderDirect;
  onReload?: () => void;
}) {
  const outcome = useValue(review.outcome);
  // A direct change of one cell writes its old value back (Stage edits off).
  const undoable = useValue(direct?.undoable ?? NO_UNDO);
  if (!outcome) return null;
  // A conflict's way out: read the rows again and keep the draft.
  const reload = outcome.kind === 'rolled-back' && outcome.conflict ? onReload : undefined;
  const partial = outcome.kind === 'unknown' ? outcome.partial : undefined;
  const text =
    outcome.kind === 'committed'
      ? `${outcome.count} ${outcome.count === '1' ? 'change' : 'changes'} committed.${outcome.refreshed ? '' : ' Results need refresh.'}`
      : outcome.kind === 'unknown'
        ? partial
          ? `Write outcome unknown. ${partial.message}`
          : 'Write outcome unknown. The commit was not confirmed, so the changes may be saved. Check the database before you apply again.'
        : `Changes rolled back. ${outcome.message}${outcome.row ? ` (${outcome.row})` : ''}`;
  const notes = outcome.kind === 'committed' ? (outcome.notes ?? []) : [];
  return (
    <>
      <OutcomeStrip
        tone={outcome.kind === 'committed' ? 'success' : 'error'}
        text={text}
        notes={notes}
        onDismiss={() => review.dismissOutcome()}
        {...(reload ? { reload } : {})}
        {...(undoable && direct ? { undo: () => direct.undo() } : {})}
      />
      {partial && <ChangeOutcomeList partial={partial} />}
    </>
  );
}

/**
 * The draft's band over the grid: the last apply's outcome, the count, the new rows, the stale
 * state, Copy and Discard. The outcome shows at any count: a rollback and an unknown outcome keep
 * the draft.
 */
/** Why a read's cells no longer edit. */
const EDIT_EXPIRED_TEXT =
  'This result can no longer be edited: its edit snapshot lasts 30 minutes, and a write in its database ends it. Run the query again to edit.';

export function DraftStrip({
  mutation,
  review,
  direct,
  onReload,
  onRunAgain
}: {
  mutation: ProviderMutation;
  review?: ProviderReview;
  /** The direct writes of a connection whose Stage edits setting is off. */
  direct?: ProviderDirect;
  /** Reload rows: run the draft's read again and keep the draft. */
  onReload?: () => void;
  /** Run the read again, for a result whose edit snapshot ended. */
  onRunAgain?: () => void;
}) {
  const count = useValue(mutation.count);
  const expired = useValue(mutation.expired);
  const reload = onReload ? { onReload } : {};
  return (
    <>
      {review && <OutcomeLine review={review} {...(direct ? { direct } : {})} {...reload} />}
      {/* A stale draft says it in its own strip, with Reload rows. */}
      {count === 0 && expired && onRunAgain && (
        <ResultStrip
          data-testid="edit-expired"
          actions={
            <Button size="2xs" variant="secondary" onClick={onRunAgain}>
              Run again
            </Button>
          }
        >
          <span className="min-w-0">{EDIT_EXPIRED_TEXT}</span>
        </ResultStrip>
      )}
      {count > 0 && (
        <PendingStrip mutation={mutation} {...(review ? { review } : {})} {...reload} />
      )}
    </>
  );
}

function PendingStrip({
  mutation,
  review,
  onReload
}: {
  mutation: ProviderMutation;
  review?: ProviderReview;
  onReload?: () => void;
}) {
  const count = useValue(mutation.count);
  const stale = useValue(mutation.stale);
  const busy = useValue(mutation.busy);
  const newRows = useValue(mutation.newRows);
  const outcome = useValue(review?.outcome ?? NO_OUTCOME);
  const copyable = stale || outcome?.kind === 'rolled-back';
  const reloadable = useValue(mutation.reloadable);
  const conflictLine = outcome?.kind === 'rolled-back' && outcome.conflict;
  // An unknown outcome says what to do in its own line; the stale text would say the opposite.
  const staleText = stale && outcome?.kind !== 'unknown';
  return (
    <>
      {/* Copy, export and the chart read the server's rows, not the draft. A
          draft that cannot be applied, stale or rolled back, keeps its changes as text with Copy
          draft. */}
      <PendingChangesStrip
        count={count}
        title="Not written yet. Copy, export and the chart use the rows as the database returned them."
        busy={busy}
        busyText={BUSY_DRAFT_TEXT}
        {...(staleText ? { staleText: STALE_DRAFT_TEXT } : {})}
        {...(copyable ? { onCopy: () => void mutation.copyDraft() } : {})}
        onDiscard={() => mutation.discard()}
        details={
          newRows.length > 0 && (
            <span>
              {newRows.length} new {newRows.length === 1 ? 'row' : 'rows'}
            </span>
          )
        }
        trailing={
          // A stale draft keeps its changes through Reload rows: not after an unknown
          // outcome, and not twice when the conflict line offers it.
          staleText &&
          onReload &&
          reloadable &&
          !conflictLine && (
            <Button size="2xs" variant="tint" onClick={onReload} data-testid="draft-reload">
              Reload rows
            </Button>
          )
        }
        controls={review && <ReviewControls review={review} mutation={mutation} count={count} />}
      />
      {/* The new rows are in no read: the strip lists each with its values. */}
      {newRows.length > 0 && (
        <ul
          className="m-0 px-3 py-0.5 list-none border-b text-10 shrink-0 flex flex-col"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-foreground-secondary)' }}
          aria-label="New rows"
          data-testid="draft-new-rows"
        >
          {newRows.map((row) => (
            <li key={row.draftId} className="flex items-center gap-2 min-w-0">
              <span className="font-semibold shrink-0" style={{ color: 'var(--color-warning)' }}>
                New row
              </span>
              <span className="font-mono truncate min-w-0" title={row.text}>
                {row.text}
              </span>
              <Button
                size="2xs"
                variant="ghost"
                className="ml-auto shrink-0"
                onClick={() => mutation.removeNewRow(row.draftId)}
                disabled={busy}
                title={busy ? BUSY_DRAFT_TEXT : undefined}
                data-testid={`draft-remove-row ${row.draftId}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const NO_OUTCOME = signal(null);
const NO_UNDO = signal(false);

/**
 * Apply and Review, or the apply's state and Stop while it runs. Apply writes the draft
 * with no review dialog; Review opens the dialog. A protected connection asks
 * MongoDB's confirm in both. After a conflict, Reload rows is the way out, so Apply is not the
 * band's main action (`tint`) then.
 */
function ReviewControls({
  review,
  mutation,
  count
}: {
  review: ProviderReview;
  mutation: ProviderMutation;
  count: number;
}) {
  const flow = useValue(review.flow);
  const committing = useValue(review.committing);
  // ClickHouse has no COMMIT: each write stage commits on its own, so its apply says Writing
  // once a stage went out.
  const { transaction } = useValue(mutation.gridEdits);
  const stale = useValue(mutation.stale);
  const outcome = useValue(review.outcome);
  // After a conflict, Reload rows is the way out: a review of the same rows conflicts again.
  const afterConflict = outcome?.kind === 'rolled-back' && outcome.conflict;
  if (flow === 'applying') {
    return (
      <span className="flex items-center gap-1" data-testid="apply-state">
        <span>{committing ? (transaction ? 'Committing…' : 'Writing…') : 'Applying…'}</span>
        {!committing && (
          <Button size="2xs" variant="ghost" onClick={() => review.stop()} data-testid="apply-stop">
            Stop
          </Button>
        )}
      </span>
    );
  }
  const off = stale || flow !== 'idle';
  return (
    <>
      <Button
        size="2xs"
        variant="ghost"
        disabled={off}
        onClick={() => void review.review()}
        title="See the statements before they are written"
        data-testid="draft-review"
      >
        {flow === 'preparing' ? 'Preparing…' : 'Review'}
      </Button>
      <Button
        size="2xs"
        variant={afterConflict ? 'ghost' : 'tint'}
        disabled={off}
        onClick={() => void review.applyNow()}
        data-testid="draft-apply"
      >
        Apply {count} {count === 1 ? 'change' : 'changes'}
      </Button>
    </>
  );
}
