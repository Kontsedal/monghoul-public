import { useFeatureVisibility } from '@renderer/featureVisibility/featureVisibilityContext';
import type { ReactNode } from 'react';

/**
 * Renders `children` only when the feature is visible (per the debloater).
 * Reads the visibility context directly — a sanctioned shared-component context
 * read, like FeatureGate — so views may use it without a controller hop.
 */
export function FeatureVisible({
  id,
  children,
  fallback = null
}: {
  id: string;
  children: ReactNode;
  fallback?: ReactNode;
}): React.JSX.Element {
  const { isVisible } = useFeatureVisibility();
  return <>{isVisible(id) ? children : fallback}</>;
}
