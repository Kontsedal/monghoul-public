import {
  type EngineFilter,
  engineTags,
  FEATURE_GROUPS,
  FEATURE_REGISTRY,
  type FeatureDef,
  featureShownFor
} from '@renderer/featureVisibility/featureRegistry';
import { Switch } from '@renderer/primitives/form/switch';
import { memo } from 'react';

interface InterfaceDebloaterProps {
  isVisible: (id: string) => boolean;
  setVisible: (id: string, visible: boolean) => void;
  /** False => the toggle is locked on (e.g. the last non-chart result view). */
  canHide: (id: string) => boolean;
  /** The engine whose rows show, or all of them. */
  engine?: EngineFilter;
}

/** Why a result view's switch is locked on: one view besides Chart stays on. */
export const VIEW_LOCK_TITLE = 'Kept on: one result view besides Chart must stay on.';

/** Stable grouping of registry items by `subgroup`, preserving registry order. */
function bySubgroup(items: FeatureDef[]): Array<{ subgroup?: string; items: FeatureDef[] }> {
  const order: string[] = [];
  const map = new Map<string, FeatureDef[]>();
  for (const item of items) {
    const key = item.subgroup ?? '';
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key)?.push(item);
  }
  return order.map((key) => ({ subgroup: key || undefined, items: map.get(key) ?? [] }));
}

export const InterfaceDebloater = memo(function InterfaceDebloater({
  isVisible,
  setVisible,
  canHide,
  engine = 'all'
}: InterfaceDebloaterProps) {
  const shown = FEATURE_REGISTRY.filter((f) => featureShownFor(f, engine));
  let drawn = 0;
  return (
    <div>
      {FEATURE_GROUPS.map(({ group, description }) => {
        const groupItems = shown.filter((f) => f.group === group);
        if (groupItems.length === 0) return null;
        // The rule above a group is for the groups after the first one drawn: a filter can
        // leave out the first group.
        const groupIndex = drawn++;
        return (
          /*
           * The heading has to beat the rows it introduces: size, weight and brightness, not
           * casing. Uppercase is deliberate, as in the sidebar's section headers, and the
           * subgroup's sentence case keeps the two levels apart (`interfaceDebloater.client.test.tsx`
           * pins it). A rule above each group makes the boundary structural: nine groups in one
           * scroll need it.
           */
          <div
            key={group}
            className={groupIndex > 0 ? 'mt-4 pt-4 border-t' : undefined}
            style={groupIndex > 0 ? { borderColor: 'var(--color-border)' } : undefined}
          >
            <div
              className="text-11 font-mono font-semibold uppercase leading-tight"
              style={{ color: 'var(--color-foreground)' }}
            >
              {group}
            </div>
            <div
              className="text-10 mb-2.5 mt-0.5 leading-snug"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              {description}
            </div>
            <div className="space-y-2.5">
              {bySubgroup(groupItems).map(({ subgroup, items }) => (
                <div key={subgroup ?? '_'}>
                  {/* Sentence case, deliberately — `interfaceDebloater.client.test.tsx` pins that the
                      group heading above is UPPERCASE and this is not, which is what keeps the
                      two levels apart. It separates from the item rows by weight, not casing. */}
                  {subgroup && (
                    <div
                      className="text-10 font-semibold mb-1.5"
                      style={{ color: 'var(--color-foreground-secondary)' }}
                    >
                      {subgroup}
                    </div>
                  )}
                  {/* Subtle stripes, as the Hotkeys list has: a row's label and its switch sit a
                      drawer's width apart, and a band ties the two together for the eye. Square, and
                      inside the list's box: a band pulled out past it overflows the drawer. */}
                  <div>
                    {items.map((f, index) => {
                      const visible = isVisible(f.id);
                      const locked = visible && !canHide(f.id);
                      const tags = engineTags(f.engines);
                      // The switch is described by its engines and, when locked, by why.
                      const describedBy = [
                        locked ? `feature-lock-${f.id}` : null,
                        tags.length > 0 ? `feature-engines-${f.id}` : null
                      ]
                        .filter((id) => id !== null)
                        .join(' ');
                      return (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-3 px-2 py-1.5"
                          style={
                            index % 2 === 1
                              ? { backgroundColor: 'var(--color-background-secondary)' }
                              : undefined
                          }
                          title={locked ? VIEW_LOCK_TITLE : undefined}
                        >
                          <div className="min-w-0">
                            <span
                              className="text-11 block leading-tight"
                              style={{ color: 'var(--color-foreground-secondary)' }}
                            >
                              {f.label}
                            </span>
                            {/* The engines that have the part, as quiet text under the label;
                                none on a part of every engine. Bordered chips on every row
                                pulled the eye as hard as the labels did. */}
                            {tags.length > 0 && (
                              <span
                                id={`feature-engines-${f.id}`}
                                data-testid={`feature-engine-${f.id}`}
                                className="text-10 block leading-snug"
                                style={{ color: 'var(--color-foreground-tertiary)' }}
                              >
                                <span className="sr-only">Engines: </span>
                                {tags.join(', ')}
                              </span>
                            )}
                            {/* The reason is text, not only a title: a locked switch leaves
                                the tab order, so a title could not be reached. */}
                            {locked && (
                              <span
                                id={`feature-lock-${f.id}`}
                                className="text-10 block leading-snug"
                                style={{ color: 'var(--color-foreground-tertiary)' }}
                              >
                                {VIEW_LOCK_TITLE}
                              </span>
                            )}
                            {f.description && (
                              <span
                                className="text-10 block leading-snug"
                                style={{ color: 'var(--color-foreground-tertiary)' }}
                              >
                                {f.description}
                              </span>
                            )}
                          </div>
                          {/* The name is in the sibling text, so the switch takes it as
                              `ariaLabel`. Without it a screen reader announces every one of
                              these as "switch" and nothing else. */}
                          <Switch
                            size="sm"
                            checked={visible}
                            disabled={locked}
                            // A locked switch stays reachable by keyboard and is described by
                            // the reason above it.
                            focusableWhenDisabled
                            {...(describedBy ? { describedBy } : {})}
                            onChange={(next) => setVisible(f.id, next)}
                            ariaLabel={f.label}
                            data-testid={`feature-toggle-${f.id}`}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
});
