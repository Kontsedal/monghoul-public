/**
 * The Copy button of a value with its menu: one button in the value toolbar in place of
 * a row of copy buttons. The menu opens under the button's right edge. A click that a key fired
 * puts the focus in the menu.
 */
import { Menu, type MenuItem } from '@renderer/components/menu';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { useRef, useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';

export function RedisCopyMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  // A click that a key fired has `detail` 0: the menu then takes the focus.
  const [byKey, setByKey] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <ToolbarButton
        ref={button}
        onClick={(event) => {
          setByKey(event.detail === 0);
          setOpen((was) => !was);
        }}
        title="Copy"
        aria-haspopup="menu"
        aria-expanded={open}
        className="gap-0.5 text-xs"
        data-testid="redis-copy-menu"
      >
        Copy
        <MdArrowDropDown size={14} aria-hidden="true" />
      </ToolbarButton>
      <Menu
        items={items}
        anchorEl={button.current}
        open={open}
        onClose={() => setOpen(false)}
        minWidth={180}
        focusOnOpen={byKey}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      />
    </>
  );
}
