import { useEffect, useRef } from 'react';
import { claimEscape, type EscapeClaim } from './escapeClaims';

/**
 * Claim Escape while `active` is true (`escapeClaims.ts`), released when it turns false or on
 * unmount. A new `claim` function does not re-register (that would move it above surfaces opened
 * later); the latest is read through a ref. A passive effect on purpose: `Modal` claims in a layout
 * effect, and layout effects run first, so a popup opening with its modal still claims after it and
 * answers first.
 */
export function useEscapeClaim(active: boolean, claim: EscapeClaim): void {
  const claimRef = useRef(claim);
  claimRef.current = claim;
  useEffect(() => {
    if (!active) return undefined;
    return claimEscape((e) => claimRef.current(e));
  }, [active]);
}
