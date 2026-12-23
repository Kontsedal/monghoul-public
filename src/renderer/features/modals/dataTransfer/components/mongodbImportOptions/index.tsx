import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import type { WriteStrategy } from '@shared/dataTransfer';
import type React from 'react';
import { MdSettings } from 'react-icons/md';

interface MongoDBImportOptionsProps {
  writeStrategy: WriteStrategy;
  onWriteStrategyChange: (value: WriteStrategy) => void;
  stopOnError: boolean;
  onStopOnErrorChange: (value: boolean) => void;
  typeInference: boolean;
  onTypeInferenceChange: (value: boolean) => void;
  /** Hide type inference checkbox (irrelevant for JSON which already has types) */
  hideTypeInference?: boolean;
  /**
   * A SQL table's import (this component through an adapter): its own strategy
   * labels and warning, and no Stop on First Error, because a SQL import always stops at the
   * first refused row.
   */
  strategyOptions?: {
    value: WriteStrategy;
    label: string;
    disabled?: boolean;
    description?: string;
  }[];
  dropWarning?: string;
  hideStopOnError?: boolean;
  /** The section's note under the select. */
  strategyDescription?: string;
  /** The options do not change, for example while the dialog's task runs. */
  disabled?: boolean;
}

const MONGODB_STRATEGIES: { value: WriteStrategy; label: string }[] = [
  { value: 'insert', label: 'Insert Only (Skip duplicates)' },
  { value: 'upsert', label: 'Upsert (Update or insert by _id)' },
  { value: 'drop-insert', label: 'Drop & Insert (Clear collection first)' }
];

export const MongoDBImportOptions: React.FC<MongoDBImportOptionsProps> = ({
  writeStrategy,
  onWriteStrategyChange,
  stopOnError,
  onStopOnErrorChange,
  typeInference,
  onTypeInferenceChange,
  hideTypeInference,
  strategyOptions = MONGODB_STRATEGIES,
  dropWarning = 'This will delete all existing documents before importing',
  hideStopOnError,
  strategyDescription = 'How to handle existing collections and documents',
  disabled = false
}) => {
  return (
    <>
      <FormSection title="Import Strategy" icon={MdSettings}>
        <FormField label="Write Mode" description={strategyDescription}>
          <Select
            /* Named, like the export modal's two Selects: `FormField`'s label is a sibling and
               does not reach this control, so it would have no accessible name. The testid lets
               a scene reach the drop-insert warning below. */
            aria-label="Write mode"
            data-testid="import-write-mode"
            value={writeStrategy}
            onChange={(value) => onWriteStrategyChange(value as WriteStrategy)}
            options={strategyOptions}
            disabled={disabled}
          />
        </FormField>
        {writeStrategy === 'drop-insert' && (
          /*
            `variant="warning"`, not `error`. In this app `error` means something HAS gone wrong,
            and this is a hazard the user is about to choose.
          */
          <AlertBox variant="warning" title="Warning:">
            {dropWarning}
          </AlertBox>
        )}
      </FormSection>

      {/* A section with no option is not drawn: a SQL import has neither. */}
      {!(hideStopOnError && hideTypeInference) && (
        <FormSection title="Processing Options" variant="outlined">
          <div className="space-y-2.5">
            {!hideStopOnError && (
              <Checkbox
                checked={stopOnError}
                onChange={onStopOnErrorChange}
                disabled={disabled}
                label="Stop on First Error"
                description="Otherwise errors are logged and import continues"
              />
            )}
            {!hideTypeInference && (
              <Checkbox
                checked={typeInference}
                onChange={onTypeInferenceChange}
                disabled={disabled}
                label="Auto-convert Types"
                description="Convert text to numbers, booleans, nulls, ISO dates and inline JSON; codes such as 00123 stay text"
              />
            )}
          </div>
        </FormSection>
      )}
    </>
  );
};
