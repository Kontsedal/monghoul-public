/** The Settings drawer's Interface page: which parts of the UI show, for every engine or one. */
import type { AppMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.types';
import { ENGINES, type EngineFilter } from '@renderer/featureVisibility/featureRegistry';
import { Select } from '@renderer/primitives/form/select';
import { InterfaceDebloater } from './interfaceDebloater';

/** The Interface page's filter: every engine, or one. */
const ENGINE_FILTER_OPTIONS = [
  { value: 'all', label: 'All engines' },
  ...ENGINES.map(({ id, label }) => ({ value: id, label }))
];

export function InterfaceSettings({ controller }: { controller: AppMenuDrawerController }) {
  const {
    isFeatureVisible,
    setFeatureVisible,
    canHideFeature,
    interfaceEngine,
    setInterfaceEngine
  } = controller;
  return (
    <>
      <p
        className="px-3 pt-2.5 pb-1 text-10 leading-relaxed"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Hide parts of the UI you don’t use. A switch hides the part on every engine it names; a part
        with no engine named is on every engine. Hidden actions still work via their keyboard
        shortcut or the command palette where one exists.
      </p>
      <div className="px-3 pt-1.5 flex items-center gap-2">
        <span className="text-11 shrink-0" style={{ color: 'var(--color-foreground-secondary)' }}>
          Show
        </span>
        <Select
          options={ENGINE_FILTER_OPTIONS}
          value={interfaceEngine}
          onChange={(value) => setInterfaceEngine(value as EngineFilter)}
          selectSize="sm"
          className="w-40 min-w-0"
          aria-label="Show the parts of one engine"
          data-testid="interface-engine-filter"
        />
      </div>
      <div className="px-3 pb-2.5 pt-2.5">
        <InterfaceDebloater
          isVisible={isFeatureVisible}
          setVisible={setFeatureVisible}
          canHide={canHideFeature}
          engine={interfaceEngine}
        />
      </div>
    </>
  );
}
