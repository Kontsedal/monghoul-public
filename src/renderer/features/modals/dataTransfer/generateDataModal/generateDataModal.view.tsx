import type {
  GenerateDataController,
  SqlGenerateView
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { SyntaxHighlightedJSON } from '@renderer/results/values/jsonHighlight';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdAdd, MdAutoAwesome, MdContentCopy, MdDataObject, MdRefresh } from 'react-icons/md';

export const GenerateDataView = memo(function GenerateDataView({
  controller: ctrl
}: {
  controller: GenerateDataController;
}) {
  /** A SQL table: the columns are fixed, so there is no Add and no Delete. */
  const sql = ctrl.sql ?? null;
  return (
    <Modal
      dismissable={!ctrl.isGenerating}
      title="Generate Data"
      size="lg"
      data-testid="generate-modal"
    >
      <div className="flex flex-col flex-1 min-h-0">
        <div
          className="px-4 pt-2 shrink-0"
          style={{
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <ModalBreadcrumb
            segments={[
              { label: ctrl.connectionName },
              { label: ctrl.dbName },
              { label: ctrl.collectionName, highlight: true }
            ]}
          />
        </div>
        {/* Header. It wraps, so the count and the field note stay inside a narrow window. */}
        <div
          className="px-4 py-3 border-b flex flex-wrap items-center gap-x-4 gap-y-1 shrink-0"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <div className="flex items-center gap-2">
            <label
              htmlFor="generate-data-count"
              className="text-xs font-medium"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              Count:
            </label>
            <Input
              id="generate-data-count"
              data-testid="generate-count"
              type="number"
              value={ctrl.documentCount}
              onChange={(e) => ctrl.setDocumentCount(e.target.value)}
              min="1"
              max="100000"
              disabled={ctrl.inputsLocked}
              inputSize="sm"
              className="w-24"
            />
          </div>
          <div className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
            {ctrl.enabledCount} field{ctrl.enabledCount !== 1 ? 's' : ''} enabled • Max: 100k
          </div>
        </div>

        {/* Main content — side by side only where both halves fit.
            Each pane is `w-1/2`, so in a 320px window the field tree gets about 150px and has to
            hold an expand toggle, a checkbox, a type icon, a name input, a type select and a
            delete button. Nothing fits, and letting the name input shrink alone only moved the
            overflow from 20px to 160px. Below `md` the panes stack at full width. */}
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-0">
          <div
            className="w-full md:w-1/2 min-h-0 flex flex-col border-b md:border-b-0 md:border-r"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <div
              className="px-3 border-b flex items-center justify-between shrink-0"
              style={{
                borderColor: 'var(--color-border)',
                backgroundColor: 'var(--color-background-secondary)',
                height: '40px'
              }}
            >
              <span
                className="text-10 font-mono uppercase"
                style={{ color: 'var(--color-foreground)' }}
              >
                Fields
              </span>
              {!sql && (
                <Button
                  onClick={() => ctrl.addField()}
                  size="sm"
                  variant="secondary"
                  disabled={ctrl.inputsLocked}
                >
                  <MdAdd size={14} />
                  Add
                </Button>
              )}
            </div>
            <div
              className="flex-1 overflow-y-auto overflow-x-hidden min-h-0"
              style={{ height: '100%' }}
            >
              <div className="p-2">
                {sql && <SqlNotices sql={sql} />}
                {sql && ctrl.fields.length === 0 ? (
                  sql.loading ? (
                    <div className="flex items-center justify-center py-6">
                      <MdRefresh
                        size={20}
                        className="animate-spin"
                        style={{ color: 'var(--color-info)' }}
                      />
                    </div>
                  ) : null
                ) : ctrl.fields.length === 0 ? (
                  <div
                    className="flex flex-col items-center justify-center h-full text-xs"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    <MdDataObject size={28} className="mb-2 opacity-40" />
                    <p>No fields configured</p>
                    <Button
                      onClick={() => ctrl.addField()}
                      size="sm"
                      variant="primary"
                      className="mt-3"
                      disabled={ctrl.inputsLocked}
                    >
                      <MdAdd size={14} />
                      Add Field
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {ctrl.fields.map((field) => (
                      <FieldNodeRow
                        key={field.id}
                        node={field}
                        expanded={ctrl.expandedNodes.has(field.id)}
                        expandedNodes={ctrl.expandedNodes}
                        onToggleExpanded={ctrl.toggleExpanded}
                        onUpdate={ctrl.updateField}
                        onDelete={ctrl.deleteField}
                        onAddChild={ctrl.addField}
                        disabled={ctrl.inputsLocked}
                        sql={sql?.rows[field.id]}
                        {...(sql ? { onSourceChange: sql.setSource } : {})}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="w-full md:w-1/2 min-h-0 flex flex-col">
            <div
              className="px-3 border-b flex items-center justify-between shrink-0"
              style={{
                borderColor: 'var(--color-border)',
                backgroundColor: 'var(--color-background-secondary)',
                height: '40px'
              }}
            >
              <span
                className="text-10 font-mono uppercase"
                style={{ color: 'var(--color-foreground)' }}
              >
                Preview
              </span>
              <div className="flex items-center" style={{ height: '28px' }}>
                {ctrl.previewDocs.length > 0 && (
                  <Button onClick={ctrl.handleCopyPreview} size="sm" variant="secondary">
                    <MdContentCopy size={14} />
                    Copy
                  </Button>
                )}
              </div>
            </div>
            <div
              className="flex-1 overflow-y-auto overflow-x-hidden min-h-0"
              style={{ height: '100%' }}
            >
              <div className="p-2">
                {ctrl.previewLoading && (
                  <div className="flex items-center justify-center h-full">
                    <MdRefresh
                      size={20}
                      className="animate-spin"
                      style={{ color: 'var(--color-info)' }}
                    />
                  </div>
                )}
                {!ctrl.previewLoading && ctrl.previewError && (
                  <AlertBox variant="error" title="Preview failed:">
                    {ctrl.previewError}
                  </AlertBox>
                )}
                {!ctrl.previewLoading && !ctrl.previewError && ctrl.previewDocs.length === 0 && (
                  <div
                    className="flex items-center justify-center h-full text-xs"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    {sql?.problem
                      ? 'No preview while Generate is off'
                      : 'Enable fields to see preview'}
                  </div>
                )}
                {!ctrl.previewLoading && ctrl.previewDocs.length > 0 && (
                  /* A long line wraps anywhere: an ObjectId or an email would run past a 280px
                     window and be cut off by the pane. */
                  <div
                    className="rounded p-2.5 border [overflow-wrap:anywhere]"
                    data-testid="generate-preview"
                    style={{
                      color: 'var(--color-foreground-secondary)',
                      backgroundColor: 'var(--color-background)',
                      borderColor: 'var(--color-border)'
                    }}
                  >
                    {/*
                      The result viewer's own renderer, not `JSON.stringify`. The sidecar returns
                      Extended JSON, so a plain stringify would draw an ObjectId as
                      `{ "$oid": "66c8…" }`, which reads as an OBJECT about to be generated. This
                      draws `ObjectId("66c8…")` and `ISODate(…)`, in the type colours the rest of
                      the app uses.
                    */}
                    <SyntaxHighlightedJSON value={ctrl.previewDocs} maxLines={400} />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* While the run goes, the footer is its progress and its one cancel. `danger`, because
            the documents it already wrote stay in the collection. */}
        <ModalFooter
          onCancel={() => ctrl.closeModal(ctrl.modalId)}
          task={
            ctrl.isGenerating
              ? {
                  cancelLabel: 'Cancel Generation',
                  onCancel: ctrl.cancel,
                  progress: ctrl.generateProgress
                }
              : undefined
          }
        >
          <Button
            data-testid="generate-start-btn"
            onClick={ctrl.handleGenerate}
            variant="primary"
            size="sm"
            disabled={
              ctrl.enabledCount === 0 || (sql !== null && (sql.loading || sql.problem !== null))
            }
          >
            <MdAutoAwesome size={14} />
            Generate {ctrl.documentCount}
          </Button>
        </ModalFooter>
      </div>
    </Modal>
  );
});

/**
 * What the SQL window says above its columns: a table it could not read, why Generate is off, and
 * the review's notes (the CHECK count, a foreign key that takes NULL).
 */
const SqlNotices = ({ sql }: { sql: SqlGenerateView }) => (
  <div className="flex flex-col gap-1.5 pb-2" data-testid="generate-sql-notices">
    {sql.loadError !== null && (
      <AlertBox variant="error" title="Cannot generate:">
        {sql.loadError}
      </AlertBox>
    )}
    {sql.problem !== null && (
      <AlertBox variant="warning" title="Generate is off:">
        <span data-testid="generate-sql-problem">{sql.problem}</span>
      </AlertBox>
    )}
    {sql.notes.map((note) => (
      <p key={note} className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {note}
      </p>
    ))}
  </div>
);

import { FieldNodeRow } from './generateDataModal.fields';
