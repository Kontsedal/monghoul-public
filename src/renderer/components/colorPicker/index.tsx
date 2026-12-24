import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck, MdColorLens } from 'react-icons/md';

export interface ColorPickerProps {
  value?: string;
  onChange: (color: string) => void;
  predefinedColors?: string[];
  className?: string;
}

const DEFAULT_COLORS = [
  '#ef4444', // red
  '#f97316', // orange
  '#f59e0b', // amber
  '#eab308', // yellow
  '#00D474', // emerald
  '#22c55e', // green
  '#14b8a6', // teal
  '#06b6d4', // cyan
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#d946ef', // fuchsia
  '#ec4899' // pink
];

export const ColorPicker: React.FC<ColorPickerProps> = ({
  value = '',
  onChange,
  predefinedColors = DEFAULT_COLORS,
  className = ''
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [customColor, setCustomColor] = useState(
    value && !predefinedColors.includes(value) ? value : ''
  );
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const updateDropdownPosition = useCallback(() => {
    if (!containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const estimatedHeight = 320; // Approximate height of color picker
    const estimatedWidth = 240;

    let top = rect.bottom + 4;
    let left = rect.left;

    // Adjust if dropdown goes off bottom
    if (top + estimatedHeight > viewportHeight - 8) {
      top = rect.top - estimatedHeight - 4;
      if (top < 8) top = 8;
    }

    // Adjust if dropdown goes off right
    if (left + estimatedWidth > viewportWidth - 8) {
      left = viewportWidth - estimatedWidth - 8;
    }
    if (left < 8) left = 8;

    setDropdownPosition({ top, left });
  }, []);

  useEffect(() => {
    if (isOpen) {
      updateDropdownPosition();
    }
  }, [isOpen, updateDropdownPosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleScroll = () => updateDropdownPosition();
    const handleResize = () => updateDropdownPosition();

    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [isOpen, updateDropdownPosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleColorSelect = (color: string) => {
    onChange(color);
    if (predefinedColors.includes(color) || !color) {
      setCustomColor('');
    }
    setIsOpen(false);
  };

  const handleCustomColorChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newColor = e.target.value;
    setCustomColor(newColor);
    if (newColor.match(/^#[0-9A-Fa-f]{6}$/)) {
      onChange(newColor);
    }
  };

  const handleCustomColorSubmit = () => {
    if (customColor.match(/^#[0-9A-Fa-f]{6}$/)) {
      onChange(customColor);
      setIsOpen(false);
    }
  };

  const isValidHexColor = (color: string) => {
    return /^#[0-9A-Fa-f]{6}$/.test(color);
  };

  // Update customColor when value changes externally
  useEffect(() => {
    if (value && !predefinedColors.includes(value)) {
      setCustomColor(value);
    } else if (!value) {
      setCustomColor('');
    }
  }, [value, predefinedColors]);

  const displayColor = value || '#6b7280'; // gray-500 as default
  const isCustomColor = value && !predefinedColors.includes(value);

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        /*
          The button stands beside an `Input` and must read as the same control: the same
          `rounded-md` corner, `--color-border-control` edge and `text-12` label.
          `--color-border-control` is the token every field's edge uses, solved per theme for
          WCAG 1.4.11's boundary contrast (`theme/resolver.ts`).
        */
        className="flex items-center gap-2 px-3 h-9 border rounded-md transition-colors group bg-background-secondary border-[var(--color-border-control)] text-foreground hover:bg-hover hover:border-border-hover"
      >
        {/*
          16px with one border weight, the size of the palette icon at the other end. A filled
          swatch shows the padding exactly: in the 34px content box it leaves 9px above and below
          against 12px on its left, close to the 8px against 12px of the `Input` beside it.
        */}
        <div
          className="w-4 h-4 rounded-sm border transition-colors border-border group-hover:border-border-hover"
          style={{ backgroundColor: displayColor }}
        />
        <span className="text-12 font-medium text-foreground-secondary">
          {isCustomColor ? 'Custom Color' : value ? 'Preset Color' : 'No Color'}
        </span>
        <MdColorLens
          className="transition-colors text-foreground-tertiary group-hover:text-foreground-secondary"
          size={16}
        />
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            className="fixed z-popover backdrop-blur-sm border rounded-lg p-3 w-60 bg-background-tertiary border-border"
            style={{
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`
            }}
          >
            <div className="space-y-3">
              <div>
                <div className="text-xs font-medium mb-2 px-1 text-foreground-tertiary">
                  Preset Colors
                </div>
                <div className="grid grid-cols-6 gap-2">
                  {predefinedColors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => handleColorSelect(color)}
                      className={cn(
                        'w-8 h-8 rounded-lg transition-[transform,box-shadow]',
                        value === color
                          ? 'scale-110 shadow-[0_0_0_2px_var(--color-primary),0_0_0_4px_var(--color-background-tertiary)]'
                          : 'hover:scale-110 hover:shadow-[0_0_0_1px_var(--color-border)]'
                      )}
                      style={{ backgroundColor: color }}
                      title={color}
                    >
                      {value === color && (
                        <MdCheck
                          className="w-full h-full drop-shadow-lg text-action-text"
                          size={16}
                        />
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => handleColorSelect('')}
                  className={cn(
                    'w-full flex items-center gap-2 px-2 py-1.5 rounded text-xs transition-colors border',
                    !value
                      ? 'bg-selection border-primary text-foreground'
                      : 'border-[var(--color-border-control)] text-foreground-tertiary hover:bg-hover hover:text-foreground-secondary'
                  )}
                >
                  <div className="w-5 h-5 rounded border-2 border-dashed border-border" />
                  <span className="font-medium">No Color</span>
                  {!value && <MdCheck className="ml-auto text-primary" size={14} />}
                </button>
              </div>

              <div className="border-t border-border pt-3">
                <div className="text-xs font-medium mb-2 px-1 text-foreground-tertiary">
                  Custom Color
                </div>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type="color"
                      value={customColor || '#6b7280'}
                      onChange={(e) => {
                        const newColor = e.target.value;
                        setCustomColor(newColor);
                        onChange(newColor);
                      }}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                    {/* `h-7` to match the `Input` `sm` beside it. */}
                    <div
                      className="w-full h-7 rounded border-2 cursor-pointer transition-colors border-border"
                      style={{ backgroundColor: customColor || '#6b7280' }}
                    />
                  </div>
                  <div className="flex-1">
                    {/* `Input` draws the three-state border (`primitives/form/fieldSurface`):
                        green while the hex parses, red while it does not, resting while empty. */}
                    <Input
                      type="text"
                      value={customColor}
                      onChange={handleCustomColorChange}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleCustomColorSubmit();
                        }
                      }}
                      placeholder="#000000"
                      // Its own name: the popup is a portal, but it is still inside the
                      // `FormField` around the picker, whose label names the whole picker.
                      aria-label="Custom color"
                      inputSize="sm"
                      className="font-mono"
                      invalid={!!customColor && !isValidHexColor(customColor)}
                      valid={!!customColor && isValidHexColor(customColor)}
                      maxLength={7}
                    />
                  </div>
                </div>
                {customColor && isValidHexColor(customColor) && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      onChange(customColor);
                      setIsOpen(false);
                    }}
                    className="mt-2 w-full"
                  >
                    Apply Custom Color
                  </Button>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
