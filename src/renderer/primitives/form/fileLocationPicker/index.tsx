import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import type React from 'react';
import { MdCheckCircle, MdFolder, MdInsertDriveFile } from 'react-icons/md';

interface FileLocationPickerProps {
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
  mode?: 'file' | 'directory';
  placeholder?: string;
  readOnly?: boolean;
  error?: string;
  className?: string;
  /** The value and Browse do not change, for example while the dialog's task runs. */
  disabled?: boolean;
}

export const FileLocationPicker: React.FC<FileLocationPickerProps> = ({
  value,
  onChange,
  onBrowse,
  mode = 'file',
  placeholder = 'Select a file...',
  readOnly = true,
  error,
  className = '',
  disabled = false
}) => {
  const Icon = mode === 'directory' ? MdFolder : MdInsertDriveFile;
  const hasValue = value.trim() !== '';

  const handleBrowseClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onBrowse();
  };

  return (
    <div className={className}>
      <div className="flex items-stretch gap-2">
        <div className="relative flex-1">
          <Input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            readOnly={readOnly}
            disabled={disabled}
            error={error}
            className={hasValue ? 'pr-8 font-mono' : ''}
            wrapperClassName="mb-0"
          />
          {hasValue && !error && (
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
              <MdCheckCircle size={16} className="text-success" />
            </div>
          )}
        </div>
        {/*
          `secondary`, not `primary`. Browse opens a file dialog: it is a step on the way to the
          thing the modal does, not the thing itself. As a primary fill it would be the only
          saturated button in the Export dialog while `Start Export` (disabled until a location is
          chosen, so without its fill) sits in the footer. Every call site is an import or export
          flow where the same reasoning holds.
        */}
        <Button
          type="button"
          data-testid="file-location-browse"
          onClick={handleBrowseClick}
          variant="secondary"
          size="md"
          className="shrink-0"
          disabled={disabled}
        >
          <Icon size={16} className="mr-1.5" />
          Browse
        </Button>
      </div>
      {/*
        No error `<p>` here: `Input` is handed the same `error` and renders one of its own
        (`primitives/form/input/index.tsx`), so a second one would print the message twice.
      */}
    </div>
  );
};
