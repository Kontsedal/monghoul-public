import { ColorPicker } from '@renderer/components/colorPicker';
import { PRESET_COLORS } from '@renderer/features/modals/system/connectionModal/connectionModal.helpers';
import { Input } from '@renderer/primitives/form/input';
import { FormField } from '@renderer/primitives/layout/formSection';
import { memo } from 'react';

/**
 * The common header of the engine forms: Connection Name and Color.
 *
 * One column below `md`, side by side above it. The Color picker does not shrink, so a row
 * below about 300px would ask the name field for a negative width and run it past the modal.
 * The breakpoint is `md` because that is where `FormGrid` stacks.
 */
export const ConnectionNameRow = memo(function ConnectionNameRow({
  name,
  onNameChange,
  error,
  color,
  onColorChange,
  placeholder = 'Leave empty to name it after the host'
}: {
  name: string;
  onNameChange: (value: string) => void;
  error?: string | undefined;
  color: string;
  onColorChange: (value: string) => void;
  /** What an empty name becomes: the host, or a SQLite file. */
  placeholder?: string;
}) {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-start">
      <div className="flex-1 min-w-0">
        {/* NOT `required`: an empty name is named after the host on the save, so a required
            marker would be a false claim. */}
        <FormField label="Connection Name" error={error}>
          <Input
            placeholder={placeholder}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            maxLength={100}
            autoFocus
            // `invalid`, not `error`: the `FormField` above prints the message, and this asks
            // for the red border only.
            invalid={!!error}
            data-testid="connection-name-input"
          />
        </FormField>
      </div>
      <div className="shrink-0" data-testid="connection-color-picker">
        <FormField label="Color">
          <ColorPicker value={color} onChange={onColorChange} predefinedColors={PRESET_COLORS} />
        </FormField>
      </div>
    </div>
  );
});
