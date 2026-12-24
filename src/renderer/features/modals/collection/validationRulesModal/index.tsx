/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { validationRulesController } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.controller';
import type { ValidationRulesModalProps } from '@renderer/features/modals/collection/validationRulesModal/validationRulesModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useValidationRulesBridge } from './validationRulesModal.bridge';
import { ValidationRulesView } from './validationRulesModal.view';

export type { ValidationRulesModalProps };

export function ValidationRulesModal(_props: ValidationRulesModalProps) {
  const api = useModalApi<CtrlApi<typeof validationRulesController>>();
  if (api === null) return null;
  return <ValidationRulesBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ValidationRulesBound({ api }: { api: CtrlApi<typeof validationRulesController> }) {
  const controller = useValidationRulesBridge(api);
  return <ValidationRulesView controller={controller} />;
}
