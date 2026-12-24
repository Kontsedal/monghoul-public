import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import type { CreateIndexController } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { Button } from '@renderer/primitives/form/button';
import { FormRow, FormRowField, FormSection } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import {
  MdAdd,
  MdArrowDownward,
  MdArrowUpward,
  MdDelete,
  MdKeyboardArrowDown,
  MdKeyboardArrowUp,
  MdList
} from 'react-icons/md';
import { MongoIndexSection } from './createIndexModal.mongoSection';
import { SqlIndexSection } from './createIndexModal.sqlSection';

export const CreateIndexView = memo(function CreateIndexView({
  controller: ctrl
}: {
  controller: CreateIndexController;
}) {
  return (
    <Modal
      dismissable={!ctrl.isPending && !ctrl.sql?.running}
      title="Create Index"
      size="md"
      data-testid="create-index-modal"
    >
      <form onSubmit={ctrl.onSubmit} className="flex flex-col flex-1 min-h-0">
        <ModalContent>
          <ModalBreadcrumb
            segments={
              ctrl.sql?.segments ?? [
                { label: ctrl.connectionName },
                { label: ctrl.dbName },
                { label: ctrl.collectionName, highlight: true }
              ]
            }
          />

          <FormSection title={ctrl.sql?.fieldsTitle ?? 'Index Fields'} icon={MdList}>
            <div className="space-y-1">
              {ctrl.fields.map((field, index) => (
                // A `FormRow`: below the modal floor the field takes a line of its own,
                // and the order buttons, the ASC or DESC toggle and Remove go on the line under it.
                <div key={field.id}>
                  <FormRow
                    className="rounded-md px-1.5 py-1 transition-colors"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--color-background-tertiary) 50%, transparent)'
                    }}
                  >
                    {ctrl.fields.length > 1 && <FieldOrderButtons ctrl={ctrl} index={index} />}

                    <FormRowField>
                      <AutocompleteInput
                        value={field.field}
                        onChange={(value) => ctrl.updateFieldName(field.id, value)}
                        onSelect={(value) => ctrl.updateFieldName(field.id, value)}
                        options={ctrl.availableFieldOptions}
                        placeholder={ctrl.sql?.fieldPlaceholder ?? 'field name...'}
                        wrapperClassName="font-mono text-sm"
                        showAllOnFocus
                        data-testid={`create-index-field-${index}`}
                      />
                    </FormRowField>

                    {(!ctrl.sql || ctrl.sql.orderToggle) && (
                      <button
                        type="button"
                        onClick={() => ctrl.toggleFieldOrder(field.id)}
                        className="flex items-center justify-center gap-0.5 w-12 h-9 rounded-md transition-colors font-mono text-10 font-bold shrink-0"
                        style={{
                          // Both directions read the same: the arrow says which way it points, and
                          // neither ascending nor descending is a status. Info-blue vs warning-amber
                          // would make flipping to DESC look like a problem.
                          //
                          // The button takes the field's height, corner and edge token so it is
                          // easy
                          // to find, and its label is `--color-foreground`: a toggle a user has to
                          // read and press, not a caption.
                          backgroundColor: 'var(--color-background-tertiary)',
                          color: 'var(--color-foreground)',
                          border: '1px solid var(--color-border-control)'
                        }}
                        title={
                          field.order === 1
                            ? 'Ascending — click to toggle'
                            : 'Descending — click to toggle'
                        }
                        aria-pressed={field.order === 1}
                        data-testid={`create-index-order-${index}`}
                      >
                        {field.order === 1 ? (
                          <>
                            <MdArrowUpward size={11} />
                            <span>ASC</span>
                          </>
                        ) : (
                          <>
                            <MdArrowDownward size={11} />
                            <span>DESC</span>
                          </>
                        )}
                      </button>
                    )}

                    {ctrl.fields.length > 1 && (
                      <Button
                        type="button"
                        variant="dangerGhost"
                        size="xs"
                        onClick={() => ctrl.removeField(field.id)}
                        className="shrink-0"
                        title="Remove field"
                        aria-label="Remove field"
                      >
                        <MdDelete size={14} aria-hidden="true" />
                      </Button>
                    )}
                  </FormRow>
                  {ctrl.sql?.keyProblems[index] ? (
                    <p className="mt-0.5 pl-2 text-xs text-error">{ctrl.sql.keyProblems[index]}</p>
                  ) : (
                    ctrl.sql?.expressionKeys[index] && (
                      <p className="mt-0.5 pl-2 text-xs text-foreground-tertiary">
                        An expression: no listed column has this name.
                      </p>
                    )
                  )}
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={ctrl.addField}
              data-testid="create-index-add-field"
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors border border-dashed text-foreground-tertiary border-[var(--color-border-control)] hover:text-primary hover:border-primary hover:bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)]"
            >
              <MdAdd size={14} />
              {ctrl.sql?.addLabel ?? 'Add Field'}
            </button>
          </FormSection>

          {ctrl.sql && (
            <SqlIndexSection
              sql={ctrl.sql}
              indexName={ctrl.indexName}
              setIndexName={ctrl.setIndexName}
              defaultIndexName={ctrl.defaultIndexName}
              disabled={ctrl.isPending}
            />
          )}
          {!ctrl.sql && <MongoIndexSection ctrl={ctrl} />}
        </ModalContent>

        {ctrl.sql ? (
          <ModalFooter
            onCancel={() => ctrl.closeModal(ctrl.modalId)}
            {...(ctrl.sql.running
              ? {
                  task: {
                    cancelLabel: 'Cancel Index Build',
                    onCancel: ctrl.sql.stop,
                    cancelVariant: ctrl.sql.stopDanger
                      ? ('danger' as const)
                      : ('secondary' as const),
                    progress: null
                  }
                }
              : {})}
          >
            {ctrl.sql.readOnly ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={ctrl.sql.openAsDraft}
                disabled={!ctrl.sql.canDraft}
              >
                Open as Draft
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={ctrl.sql.openAsDraft}
                  disabled={ctrl.isPending || !ctrl.sql.canDraft}
                  data-testid="create-index-draft"
                >
                  Open as Draft
                </Button>
                <Button
                  data-testid="create-index-submit"
                  variant="primary"
                  type="submit"
                  disabled={!ctrl.canSubmit}
                  size="sm"
                >
                  Create Index
                </Button>
              </>
            )}
          </ModalFooter>
        ) : (
          <ModalFooter onCancel={() => ctrl.closeModal(ctrl.modalId)} loading={ctrl.isPending}>
            <Button
              data-testid="create-index-submit"
              variant="primary"
              type="submit"
              disabled={ctrl.isPending || !ctrl.canSubmit}
              size="sm"
            >
              {ctrl.isPending ? 'Creating...' : 'Create Index'}
            </Button>
          </ModalFooter>
        )}
      </form>
    </Modal>
  );
});

/** Move a key up or down: the order of the keys is the index's order. */
function FieldOrderButtons({ ctrl, index }: { ctrl: CreateIndexController; index: number }) {
  return (
    <div className="flex flex-col shrink-0 -my-0.5">
      <button
        type="button"
        onClick={() => ctrl.moveFieldUp(index)}
        disabled={index === 0}
        className="p-0 transition-colors"
        style={{
          color: index === 0 ? 'var(--color-disabled)' : 'var(--color-foreground-tertiary)',
          background: 'none',
          border: 'none',
          cursor: index === 0 ? 'default' : 'pointer',
          lineHeight: 0
        }}
        title="Move up"
        aria-label="Move field up"
      >
        <MdKeyboardArrowUp size={14} />
      </button>
      <button
        type="button"
        onClick={() => ctrl.moveFieldDown(index)}
        disabled={index >= ctrl.fields.length - 1}
        className="p-0 transition-colors"
        style={{
          color:
            index >= ctrl.fields.length - 1
              ? 'var(--color-disabled)'
              : 'var(--color-foreground-tertiary)',
          background: 'none',
          border: 'none',
          cursor: index >= ctrl.fields.length - 1 ? 'default' : 'pointer',
          lineHeight: 0
        }}
        title="Move down"
        aria-label="Move field down"
      >
        <MdKeyboardArrowDown size={14} />
      </button>
    </div>
  );
}
