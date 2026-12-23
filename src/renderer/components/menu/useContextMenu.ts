import React, { useCallback } from 'react';

export interface ContextMenuState<T = unknown> {
  position: { x: number; y: number } | null;
  data: T | null;
}

export function useContextMenu<T = unknown>() {
  const [state, setState] = React.useState<ContextMenuState<T>>({
    position: null,
    data: null
  });

  const open = useCallback((e: React.MouseEvent, data: T) => {
    e.preventDefault();
    e.stopPropagation();
    setState({
      position: { x: e.clientX, y: e.clientY },
      data
    });
  }, []);

  const close = useCallback(() => {
    setState({ position: null, data: null });
  }, []);

  return {
    position: state.position,
    data: state.data,
    isOpen: state.position !== null,
    open,
    close
  };
}
