/**
 * The shapes the controllers hand their views, written here so a controller imports no React or
 * presentation module or type. Each matches the presentation type by shape: a
 * view passes the value straight to the `Select` primitive, a React ref or react-day-picker.
 */

/** One choice of a select: the `Select` primitive's option without its icon. */
export interface ChoiceOption {
  value: string;
  label: string;
  color?: string;
  description?: string;
  disabled?: boolean;
}

/** One suggestion of an autocomplete field: the `AutocompleteInput` component's option. */
export interface AutocompleteOption {
  value: string;
  label: string;
  description?: string;
}

/** A drawer of the main window: `contexts/drawerContext.tsx` opens it. */
export type DrawerId = 'theme-editor' | 'app-menu' | 'mcp-activity';

/** A finished drag of a sortable list: dnd-kit's `DragEndEvent`, by the fields read. */
export interface SortEnd {
  active: { id: string | number };
  over: { id: string | number } | null;
}

/** A ref the view attaches to an element: React's `RefObject`. */
export interface ElementRef<T> {
  current: T;
}

/** A value the view keeps across renders and the logic reads: React's `RefObject` as a box. */
export interface ValueRef<T> {
  current: T;
}

/** A ref callback: React calls it with the element on mount and with null on unmount. */
export type ElementRefCallback<T> = (element: T | null) => void;

/** A new value or a function of the previous value: React's `SetStateAction`. */
export type Updater<T> = T | ((previous: T) => T);

/** A state setter: React's `Dispatch<SetStateAction<T>>`. */
export type StateSetter<T> = (value: Updater<T>) => void;

/** A form's submit event, by the one method a handler calls: React's `FormEvent`. */
export interface FormSubmitEvent {
  preventDefault(): void;
}

/** A text input's change event, by the field a handler reads: React's `ChangeEvent`. */
export interface InputChangeEvent {
  target: { value: string };
}

/** The fixed position and size of a popover, in pixels: a subset of React's `CSSProperties`. */
export interface PopoverStyle {
  left: number;
  top: number;
  transform?: string | undefined;
  width?: number;
  maxHeight?: number;
  overflow?: 'auto';
}

/** A picked date range: react-day-picker's `DateRange`. */
export interface DayRange {
  from: Date | undefined;
  to?: Date | undefined;
}
