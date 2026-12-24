import { Separator } from 'react-resizable-panels';

interface ResizablePanelHandleProps {
  direction: 'horizontal' | 'vertical';
}

/**
 * The shared panel resize handle, one hover effect for every resizable panel. The colour is a
 * `hover:` utility because `react-resizable-panels@4`'s `Separator` forwards `className` (and
 * `style`) to its node but drops every other prop, a `data-testid` included; target
 * `[data-separator]` under a scoped ancestor instead. The dimensions stay inline, because
 * `Separator` merges its own layout styles into the same attribute.
 */
export const ResizablePanelHandle = ({ direction }: ResizablePanelHandleProps) => {
  return (
    <Separator
      className="bg-border hover:bg-primary transition-colors"
      style={{
        width: direction === 'horizontal' ? '4px' : undefined,
        height: direction === 'vertical' ? '4px' : undefined,
        cursor: direction === 'horizontal' ? 'col-resize' : 'row-resize'
      }}
    />
  );
};
