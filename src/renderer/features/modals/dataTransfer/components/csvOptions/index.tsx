import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import { FormField, FormSection } from '@renderer/primitives/layout/formSection';
import type React from 'react';

interface CSVOptionsProps {
  delimiter: string;
  onDelimiterChange: (value: string) => void;
  hasHeader: boolean;
  onHasHeaderChange: (value: boolean) => void;
  flattenArrays?: boolean;
  onFlattenArraysChange?: (value: boolean) => void;
  variant?: 'default' | 'outlined' | 'subtle';
  showFlattenArrays?: boolean;
  /** The options do not change, for example while the dialog's task runs. */
  disabled?: boolean;
}

export const CSVOptions: React.FC<CSVOptionsProps> = ({
  delimiter,
  onDelimiterChange,
  hasHeader,
  onHasHeaderChange,
  flattenArrays = false,
  onFlattenArraysChange,
  variant = 'subtle',
  showFlattenArrays = false,
  disabled = false
}) => {
  return (
    <FormSection title="CSV Options" variant={variant}>
      <FormField label="Delimiter">
        <Select
          value={delimiter}
          onChange={onDelimiterChange}
          disabled={disabled}
          options={[
            { value: ',', label: 'Comma (,)' },
            { value: '\t', label: 'Tab' },
            { value: ';', label: 'Semicolon (;)' },
            { value: '|', label: 'Pipe (|)' }
          ]}
        />
      </FormField>
      <div className="space-y-2">
        <Checkbox
          checked={hasHeader}
          onChange={onHasHeaderChange}
          label="First row contains column names"
          disabled={disabled}
        />
        {showFlattenArrays && onFlattenArraysChange && (
          <Checkbox
            checked={flattenArrays}
            onChange={onFlattenArraysChange}
            label="Expand Arrays by Index"
            description="Otherwise arrays are stringified"
          />
        )}
      </div>
    </FormSection>
  );
};
