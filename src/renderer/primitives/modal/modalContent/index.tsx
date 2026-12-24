import type React from 'react';

interface ModalContentProps {
  children: React.ReactNode;
  'data-testid'?: string;
}

/*
 * NO `max-h` OF ITS OWN. The dialog is a flex column with `max-h-[calc(100vh-6rem)]`, so
 * `flex-1 min-h-0` derives the bound from whatever chrome is actually present. A hand-computed
 * "dialog height minus header and footer" would go stale with any change to the chrome.
 */
export const ModalContent: React.FC<ModalContentProps> = ({
  children,
  'data-testid': dataTestId
}) => {
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        <div className="p-4 space-y-4" data-testid={dataTestId}>
          {children}
        </div>
      </div>
    </div>
  );
};
