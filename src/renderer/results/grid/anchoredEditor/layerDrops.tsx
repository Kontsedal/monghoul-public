/**
 * What drops from an anchored editor field, for every engine: an enum's labels and a date's
 * calendar. Each hook holds whether its drop is open, gives the layer the drop, and takes the
 * field's keys first; the owner says what a pick and a commit do. The list shows every label until
 * the user types, then the matches; arrows move or open it, Enter picks and commits, Escape closes
 * it first (`useEscapeClaim`); other text stays allowed. The calendar opens with the edit and stays
 * in step with the text through the codec; Escape closes it, Down reopens it.
 */

import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { DateCalendar, useDateCalendar } from '@renderer/results/components/edit/dateCalendar';
import { EnumOptionList } from '@renderer/results/components/edit/editInputs';
import type { DateTextCodec } from '@renderer/results/values/dateText';
import type React from 'react';
import { type ReactNode, useState } from 'react';

/** The calendar's width: the date popover's (`DateInput`). */
const CALENDAR_WIDTH = 216;

/** A drop's part of the layer: what it draws, and the field's keys it takes first. */
export interface LayerDrop {
  drop: ReactNode | undefined;
  /** A key in the field; true when the drop took it. */
  onKey: (e: React.KeyboardEvent) => boolean;
  /** The user typed in the field. */
  onTyped: () => void;
}

export function useEnumDrop({
  labels,
  text,
  onPick,
  onPickAndCommit
}: {
  labels: readonly string[];
  /** The field's text: the list filters by it once the user types. */
  text: string;
  /** A click on a label: the field takes it, and the edit stays open. */
  onPick: (label: string) => void;
  /** Enter on the highlighted label: the field takes it, and the edit commits. */
  onPickAndCommit: (label: string) => void;
}): LayerDrop {
  const [open, setOpen] = useState(true);
  const [typed, setTyped] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const items =
    typed && text !== ''
      ? labels.filter((label) => label.toLowerCase().includes(text.toLowerCase()))
      : labels;
  const shown = open && items.length > 0;
  useEscapeClaim(shown, () => {
    setOpen(false);
    return true;
  });
  return {
    drop: shown ? (
      <EnumOptionList
        embedded
        items={items}
        value={text}
        highlightIndex={highlight}
        className="py-1"
        onPick={(label) => {
          onPick(label);
          setOpen(false);
          setTyped(false);
          setHighlight(-1);
        }}
        onHighlight={setHighlight}
      />
    ) : undefined,
    onKey: (e) => {
      if (e.altKey) return false;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length > 0) {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setOpen(true);
        setHighlight((at) => (at + step + items.length) % items.length);
        return true;
      }
      const highlighted = shown ? items[highlight] : undefined;
      if (e.key === 'Enter' && highlighted !== undefined) {
        e.preventDefault();
        onPickAndCommit(highlighted);
        return true;
      }
      if (e.key === 'Escape' && shown) {
        e.preventDefault();
        setOpen(false);
        return true;
      }
      return false;
    },
    onTyped: () => {
      setTyped(true);
      setOpen(true);
      setHighlight(-1);
    }
  };
}

export function useCalendarDrop({
  text,
  codec,
  onChange,
  active = true
}: {
  text: string;
  codec: DateTextCodec;
  onChange: (text: string) => void;
  /** The edit is a date: an editor that calls the hook for another type draws and claims nothing. */
  active?: boolean;
}): LayerDrop {
  const [shownWhenActive, setOpen] = useState(true);
  const open = active && shownWhenActive;
  const calendar = useDateCalendar(text, codec, onChange);
  useEscapeClaim(open, () => {
    setOpen(false);
    return true;
  });
  return {
    drop: open ? (
      <div style={{ width: CALENDAR_WIDTH }} data-testid="edit-calendar">
        <DateCalendar calendar={calendar} />
      </div>
    ) : undefined,
    onKey: (e) => {
      if (e.altKey) return false;
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
        return true;
      }
      if (e.key === 'ArrowDown' && !open) {
        e.preventDefault();
        setOpen(true);
        return true;
      }
      return false;
    },
    onTyped: () => {}
  };
}
