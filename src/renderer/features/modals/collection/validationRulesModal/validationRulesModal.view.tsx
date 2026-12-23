import { LazyMonacoViewer } from '@renderer/editor/lazy';
import {
  ACTION_OPTIONS,
  LEVEL_OPTIONS
} from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.helpers';
import type { ValidationRulesController as Controller } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { FormRow, FormRowField } from '@renderer/primitives/layout/formSection';
import { ModalBreadcrumb } from '@renderer/primitives/modal/modalBreadcrumb';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import {
  MdDeleteOutline,
  MdError,
  MdInfoOutline,
  MdRefresh,
  MdShield,
  MdWarning
} from 'react-icons/md';

export const ValidationRulesView = memo(function ValidationRulesView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  return (
    <Modal
      dismissable={!ctrl.isPending}
      title="Validation Rules"
      size="lg"
      data-testid="validation-modal"
    >
      <ModalContent>
        <ModalBreadcrumb
          segments={[
            { label: ctrl.connectionName },
            { label: ctrl.dbName },
            { label: ctrl.collectionName, highlight: true }
          ]}
        />

        {!ctrl.isLoading && (
          <div
            className="flex items-center gap-2 px-3 py-2 rounded-md border"
            style={{
              backgroundColor: ctrl.isActive
                ? 'color-mix(in srgb, var(--color-primary) 8%, var(--color-background-secondary))'
                : 'var(--color-background-secondary)',
              borderColor: ctrl.isActive
                ? 'color-mix(in srgb, var(--color-primary) 25%, var(--color-border))'
                : 'var(--color-border)'
            }}
          >
            <MdShield
              size={16}
              style={{
                color: ctrl.isActive ? 'var(--color-primary)' : 'var(--color-foreground-tertiary)'
              }}
            />
            <span
              className="text-xs font-medium"
              style={{
                color: ctrl.isActive ? 'var(--color-primary)' : 'var(--color-foreground-tertiary)'
              }}
            >
              {ctrl.isActive ? 'Validation Active' : 'No Validation Rules'}
            </span>
            {ctrl.isActive && (
              <span
                className="text-10 px-1.5 py-0.5 rounded font-medium ml-auto"
                style={{
                  backgroundColor:
                    ctrl.queryData?.validationLevel === 'strict'
                      ? 'color-mix(in srgb, var(--color-error) 15%, transparent)'
                      : 'color-mix(in srgb, var(--color-warning) 15%, transparent)',
                  color:
                    ctrl.queryData?.validationLevel === 'strict'
                      ? 'var(--color-error)'
                      : 'var(--color-warning)'
                }}
              >
                {ctrl.queryData?.validationLevel?.toUpperCase()}
              </span>
            )}
          </div>
        )}

        {ctrl.isLoading && (
          <div
            className="flex items-center justify-center py-8"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            <svg
              aria-hidden="true"
              className="animate-spin h-5 w-5 mr-2"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle
                style={{ opacity: 0.25 }}
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                style={{ opacity: 0.75 }}
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
              />
            </svg>
            <span className="text-xs">Loading validation rules...</span>
          </div>
        )}

        {ctrl.isError && (
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <AlertBox variant="error" title="Error:">
                {ctrl.errorMessage}
              </AlertBox>
            </div>
            <button
              type="button"
              aria-label="Retry loading validation rules"
              className="p-1.5 rounded transition-colors shrink-0 text-error hover:bg-[color-mix(in_srgb,var(--color-error)_15%,transparent)]"
              onClick={() => ctrl.refetch()}
            >
              <MdRefresh size={16} />
            </button>
          </div>
        )}

        {!ctrl.isLoading && !ctrl.isError && (
          <>
            {/* Level & Action selectors. Side by side, and stacked below the modal floor. */}
            <FormRow className="items-start gap-3">
              <FormRowField>
                <div className="space-y-1.5">
                  <span
                    className="text-xs font-medium flex items-center gap-1.5"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                  >
                    <MdShield size={13} />
                    Validation Level
                  </span>
                  <Select
                    aria-label="Validation level"
                    options={LEVEL_OPTIONS}
                    value={ctrl.validationLevel}
                    onChange={ctrl.handleLevelChange}
                    data-testid="validation-level"
                  />
                  <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                    {ctrl.validationLevel === 'strict'
                      ? 'All inserts and updates must pass validation.'
                      : ctrl.validationLevel === 'moderate'
                        ? 'Existing invalid documents are not re-validated on update.'
                        : 'Validation is disabled.'}
                  </p>
                </div>
              </FormRowField>

              <FormRowField>
                <div className="space-y-1.5">
                  <span
                    className="text-xs font-medium flex items-center gap-1.5"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                  >
                    {ctrl.validationAction === 'error' ? (
                      <MdError size={13} />
                    ) : (
                      <MdWarning size={13} />
                    )}
                    Validation Action
                  </span>
                  <Select
                    aria-label="Validation action"
                    options={ACTION_OPTIONS}
                    value={ctrl.validationAction}
                    onChange={ctrl.handleActionChange}
                    data-testid="validation-action"
                  />
                  <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                    {/* With the level off, no action applies: "rejected" under Off would read as a
                        contradiction. */}
                    {ctrl.validationLevel === 'off'
                      ? 'Applies once validation is on.'
                      : ctrl.validationAction === 'error'
                        ? 'Invalid documents are rejected.'
                        : 'Invalid documents are allowed with a warning.'}
                  </p>
                </div>
              </FormRowField>
            </FormRow>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span
                  className="text-xs font-medium flex items-center gap-1.5"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  <MdInfoOutline size={13} />
                  Validator
                </span>
                {!ctrl.validatorJSON.trim() && (
                  <button
                    type="button"
                    onClick={ctrl.handleInsertTemplate}
                    data-testid="validation-jsonschema-btn"
                    className="text-10 font-medium px-2 py-0.5 rounded transition-colors border text-primary border-primary bg-transparent hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                  >
                    Insert $jsonSchema Template
                  </button>
                )}
              </div>
              {/* The editor is the field here, so its box takes a field's edge token. */}
              <div
                className="rounded-md border overflow-hidden"
                style={{
                  borderColor: ctrl.jsonError
                    ? 'var(--color-error)'
                    : 'var(--color-border-control)',
                  height: '300px'
                }}
              >
                <LazyMonacoViewer
                  value={ctrl.validatorJSON}
                  onChange={ctrl.handleValidatorChange}
                  language="json"
                  readOnly={false}
                  height="100%"
                />
              </div>
              {ctrl.jsonError && (
                <p
                  className="text-10 flex items-center gap-1"
                  style={{ color: 'var(--color-error)' }}
                >
                  <MdError size={11} />
                  {ctrl.jsonError}
                </p>
              )}
              <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                Use <code className="font-mono">$jsonSchema</code> for JSON Schema validation or
                MongoDB query operators for expression-based validation.
              </p>
            </div>
          </>
        )}
      </ModalContent>

      <ModalFooter
        onCancel={() => ctrl.closeModal(ctrl.modalId)}
        cancelLabel={ctrl.hasChanges ? 'Discard' : 'Close'}
        loading={ctrl.isPending}
        leftContent={
          ctrl.hasValidator ? (
            <Button
              data-testid="validation-remove-btn"
              variant="danger"
              onClick={ctrl.handleRemove}
              disabled={ctrl.isPending}
              size="sm"
            >
              <MdDeleteOutline size={14} />
              Remove Validation
            </Button>
          ) : undefined
        }
      >
        <Button
          data-testid="validation-save-btn"
          variant="primary"
          onClick={ctrl.handleSave}
          disabled={ctrl.isPending || !!ctrl.jsonError || !ctrl.hasChanges}
          loading={ctrl.isPending}
          size="sm"
        >
          Save Rules
        </Button>
      </ModalFooter>
    </Modal>
  );
});
