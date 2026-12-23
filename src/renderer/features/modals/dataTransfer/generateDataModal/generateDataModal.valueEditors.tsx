import { FAKER_CATEGORIES } from '@renderer/features/modals/dataTransfer/fakerMappings';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import type { FieldType, PrimitiveValueConfig } from '@shared/types';
import { useMemo } from 'react';

/**
 * The two editors a field row opens for its value: the scalar config (which options a type takes)
 * and the array config (how many elements, and the element's own config).
 *
 * The array editor renders the scalar one for its element type, which is why they are one module.
 */
interface ValueConfigEditorProps {
  config: PrimitiveValueConfig;
  type: FieldType;
  onChange: (config: PrimitiveValueConfig) => void;
  disabled: boolean;
  /**
   * The field this editor belongs to, used only to name its controls for a test id. A generated
   * document has one of these per field, so the selects need the field name to be told apart.
   */
  field?: string;
}

export const ValueConfigEditor = ({
  config,
  type,
  onChange,
  disabled,
  field
}: ValueConfigEditorProps) => {
  const fakerMethods = useMemo(() => {
    if (!config.fakerCategory) return [];
    const category = FAKER_CATEGORIES.find((c) => c.name === config.fakerCategory);
    return category?.methods || [];
  }, [config.fakerCategory]);

  const modeOptions =
    type === 'number'
      ? [
          { value: 'range', label: 'Range' },
          { value: 'faker', label: 'Faker' },
          { value: 'literal', label: 'Literal' },
          { value: 'list', label: 'List' }
        ]
      : [
          { value: 'faker', label: 'Faker' },
          { value: 'literal', label: 'Literal' },
          { value: 'list', label: 'List' }
        ];

  /*
    A FRAGMENT, not a wrapper. This renders into the control half of a `WellRow`, which already
    supplies the flex row and the gap.

    `basis-[7rem] min-w-0` on the two faker selects, and the pair is the whole point. `basis` is
    a PREFERRED width, so two of them do not fit a 290px cell and the method wraps to its own line
    with its words intact. `min-w-0` is what lets them give way below that when there is no room
    at all: a flex item keeps `min-width: auto`, so a select whose longest option is
    `MongoDB ObjectId` otherwise refuses to shrink. A fixed minimum width would push the well past
    its box in a narrow pane.
  */
  return (
    <>
      <Select
        value={config.mode}
        onChange={(value) => {
          const newConfig: PrimitiveValueConfig = {
            ...config,
            mode: value as PrimitiveValueConfig['mode']
          };
          if (value === 'range' && !newConfig.numberRange) {
            newConfig.numberRange = { min: 0, max: 100, decimals: 0 };
          }
          onChange(newConfig);
        }}
        selectSize="sm"
        className="w-20"
        disabled={disabled}
        options={modeOptions}
        data-testid={field ? `generate-field-mode-${field}` : undefined}
      />

      {config.mode === 'faker' && (
        <>
          <Select
            value={config.fakerCategory || 'lorem'}
            onChange={(value) => {
              const category = FAKER_CATEGORIES.find((c) => c.name === value);
              onChange({
                ...config,
                fakerCategory: value,
                fakerMethod: category?.methods[0]?.method || 'word'
              });
            }}
            selectSize="sm"
            className="flex-1 basis-[7rem] min-w-0"
            disabled={disabled}
            options={FAKER_CATEGORIES.map((c) => ({ value: c.name, label: c.label }))}
            data-testid={field ? `generate-field-category-${field}` : undefined}
          />
          <Select
            value={config.fakerMethod || 'word'}
            onChange={(value) => onChange({ ...config, fakerMethod: value })}
            selectSize="sm"
            className="flex-1 basis-[7rem] min-w-0"
            disabled={disabled}
            options={fakerMethods.map((m) => ({ value: m.method, label: m.label }))}
            data-testid={field ? `generate-field-method-${field}` : undefined}
          />
        </>
      )}

      {config.mode === 'range' && config.numberRange && (
        <>
          <Input
            type="number"
            value={config.numberRange.min}
            onChange={(e) =>
              onChange({
                ...config,
                numberRange: { ...config.numberRange!, min: Number(e.target.value) || 0 }
              })
            }
            placeholder="Min"
            inputSize="sm"
            className="w-16"
            disabled={disabled}
          />
          <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
            –
          </span>
          <Input
            type="number"
            value={config.numberRange.max}
            onChange={(e) =>
              onChange({
                ...config,
                numberRange: { ...config.numberRange!, max: Number(e.target.value) || 100 }
              })
            }
            placeholder="Max"
            inputSize="sm"
            className="w-16"
            disabled={disabled}
          />
          <Input
            type="number"
            value={config.numberRange.decimals || 0}
            onChange={(e) =>
              onChange({
                ...config,
                numberRange: {
                  ...config.numberRange!,
                  decimals: Math.max(0, Number(e.target.value) || 0)
                }
              })
            }
            placeholder="Dec"
            inputSize="sm"
            className="w-12"
            disabled={disabled}
            title="Decimal places"
          />
        </>
      )}

      {config.mode === 'literal' && (
        <Input
          value={config.literalValue || ''}
          onChange={(e) => onChange({ ...config, literalValue: e.target.value })}
          placeholder="Value"
          inputSize="sm"
          className="flex-1 min-w-0"
          disabled={disabled}
        />
      )}

      {config.mode === 'list' && (
        <Input
          value={config.valueList?.join(', ') || ''}
          onChange={(e) =>
            onChange({
              ...config,
              valueList: e.target.value
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean)
            })
          }
          placeholder="val1, val2, val3"
          inputSize="sm"
          className="flex-1 min-w-0"
          disabled={disabled}
        />
      )}
    </>
  );
};
