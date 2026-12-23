import { IS_MAC } from '@renderer/utils/platform';
import { useMemo } from 'react';
import { useIsFullscreen } from './useIsFullscreen';

interface PlatformInsets {
  /** Mac needs top padding in sidebar for drag region / traffic lights when not fullscreen */
  needsTitleBarTopPadding: boolean;
  /** Mac fullscreen — no traffic lights but a small spacer is still needed */
  isFullscreen: boolean;
  /** Mac needs left inset for traffic lights when sidebar is hidden and not fullscreen */
  needsTrafficLightInset: boolean;
}

export function usePlatformInsets(): PlatformInsets {
  const isFullscreen = useIsFullscreen();

  return useMemo(
    () => ({
      needsTitleBarTopPadding: IS_MAC && !isFullscreen,
      isFullscreen,
      needsTrafficLightInset: IS_MAC && !isFullscreen
    }),
    [isFullscreen]
  );
}
