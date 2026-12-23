/**
 * The Detection rules tab: which observed values become the values autocomplete, the builder and
 * Generate Data offer, and the user's decisions about single fields.
 *
 * Everything here is saved with the collection (`schema_curation`) and applied by every analysis,
 * whoever starts it.
 *
 * "Seen N times on average" is a threshold on uniqueness: `maxRatio` is 1/N.
 */
import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import { InfoTip } from '@renderer/components/infoTip';
import type { SchemaModalController as Controller } from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { TagList } from '@renderer/primitives/form/tagList';
import { formatRelativeTime } from '@renderer/utils/formatters';
import type { SchemaField } from '@shared/connectionTypes';
import { dotPath, fieldAt, MAX_TRACKED_VALUES } from '@shared/schemaCuration';
import { useMemo, useState } from 'react';

const Section = ({
  title,
  hint,
  children
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) => (
  <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-background-secondary px-4 py-3">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <h3 className="m-0 text-xs font-semibold text-foreground">{title}</h3>
      {hint && <span className="text-11 text-foreground-tertiary">{hint}</span>}
    </div>
    {children}
  </section>
);

function allPaths(fields: readonly SchemaField[], prefix: string[] = []): string[][] {
  return fields.flatMap((field) => {
    const path = [...prefix, field.name];
    return [path, ...(field.nested ? allPaths(field.nested, path) : [])];
  });
}

/** One of the "always" and "never" lists: the fields in it, and a path picker to add one. */
const ModeList = ({ ctrl, mode }: { ctrl: Controller; mode: 'always' | 'never' }) => {
  const [input, setInput] = useState('');
  const inList = ctrl.curation.fields.filter((entry) => entry.mode === mode);
  const listed = new Set(inList.map((entry) => dotPath(entry.path)));
  const paths = useMemo(() => (ctrl.schema ? allPaths(ctrl.schema.fields) : []), [ctrl.schema]);
  const options = paths
    .filter((path) => !listed.has(dotPath(path)) && !(path.length === 1 && path[0] === '_id'))
    .map((path) => ({ value: JSON.stringify(path), label: dotPath(path) }));

  return (
    <div className="flex flex-col gap-1.5">
      <TagList
        items={inList.map((entry) => dotPath(entry.path))}
        onRemove={(label) => {
          const entry = inList.find((candidate) => dotPath(candidate.path) === label);
          if (entry) ctrl.editCuration({ kind: 'setMode', path: entry.path, mode: 'auto' });
        }}
      />
      <AutocompleteInput
        value={input}
        onChange={setInput}
        onSelect={(value) => {
          const path = JSON.parse(value) as string[];
          ctrl.editCuration({ kind: 'setMode', path, mode });
          setInput('');
        }}
        options={options}
        placeholder={mode === 'always' ? 'e.g. shipping.method' : 'e.g. items.qty'}
        showAllOnFocus
        maxResults={15}
      />
    </div>
  );
};

export const RulesView = ({ ctrl }: { ctrl: Controller }) => {
  const draft = ctrl.rulesDraft;
  const preview = ctrl.rulesPreview;
  const edits = ctrl.curation.fields.flatMap((entry) =>
    (entry.edits ?? []).map((edit) => ({ path: entry.path, edit }))
  );
  const commitOnEnter = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') ctrl.commitRules();
  };
  const repeat = Math.max(1, Math.round(1 / draft.maxRatio));

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto">
      <Section
        title="Collect values"
        hint="for autocomplete, the builder's value pickers and Generate Data"
      >
        <Checkbox
          checked={draft.enabled}
          onChange={(checked) => {
            ctrl.setRulesDraft((rules) => ({ ...rules, enabled: checked }));
            ctrl.commitRules();
          }}
          label="Detect fields with a small set of repeating values"
          size="sm"
        />
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
          <label htmlFor="schema-rules-max">A field gets values when it has at most</label>
          <Input
            id="schema-rules-max"
            type="number"
            min={1}
            max={MAX_TRACKED_VALUES}
            value={draft.maxValues}
            disabled={!draft.enabled}
            onChange={(event) => {
              const value = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(value)) {
                ctrl.setRulesDraft((rules) => ({
                  ...rules,
                  maxValues: Math.min(MAX_TRACKED_VALUES, Math.max(1, value))
                }));
              }
            }}
            onBlur={ctrl.commitRules}
            onKeyDown={commitOnEnter}
            inputSize="sm"
            wrapperClassName="w-16 shrink-0"
          />
          <label htmlFor="schema-rules-repeat">distinct values, each seen</label>
          <Input
            id="schema-rules-repeat"
            type="number"
            min={1}
            max={100}
            value={repeat}
            disabled={!draft.enabled}
            onChange={(event) => {
              const value = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(value) && value >= 1) {
                ctrl.setRulesDraft((rules) => ({ ...rules, maxRatio: Math.min(1, 1 / value) }));
              }
            }}
            onBlur={ctrl.commitRules}
            onKeyDown={commitOnEnter}
            inputSize="sm"
            wrapperClassName="w-14 shrink-0"
          />
          <span>times or more on average.</span>
          <InfoTip text="Values are counted without nulls. A field with 95 nulls and 5 different strings has no values." />
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Checkbox
            checked={draft.includeNumbers}
            disabled={!draft.enabled}
            onChange={(checked) => {
              ctrl.setRulesDraft((rules) => ({ ...rules, includeNumbers: checked }));
              ctrl.commitRules();
            }}
            label="Numbers too (status codes, ratings)"
            size="sm"
          />
          <Checkbox
            checked={draft.includeArrayItems}
            disabled={!draft.enabled}
            onChange={(checked) => {
              ctrl.setRulesDraft((rules) => ({ ...rules, includeArrayItems: checked }));
              ctrl.commitRules();
            }}
            label="Array items (tags, roles)"
            size="sm"
          />
        </div>
        <p className="m-0 px-2.5 py-2 rounded-md border border-dashed border-border bg-background text-xs text-foreground-secondary">
          {preview === null ? (
            'Re-analyze to preview these rules: this schema is older than the value counts they need.'
          ) : (
            <>
              On the stored sample, these rules give{' '}
              <b className="text-foreground">{preview.count}</b>{' '}
              {preview.count === 1 ? 'field' : 'fields'} values
              {preview.count !== preview.current ? ` (now ${preview.current})` : ''}.
              {preview.added.length > 0 && ` Adds ${preview.added.join(', ')}.`}
              {preview.removed.length > 0 && ` Drops ${preview.removed.join(', ')}.`} No new sample
              needed.
            </>
          )}
        </p>
      </Section>

      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(16rem, 100%), 1fr))' }}
      >
        <Section
          title="Always collect values"
          hint={`At most ${MAX_TRACKED_VALUES}, even here. A field with more values gets them on the next analysis.`}
        >
          <ModeList ctrl={ctrl} mode="always" />
        </Section>
        <Section title="Never collect values" hint="For values that are noise, like quantities">
          <ModeList ctrl={ctrl} mode="never" />
        </Section>
      </div>

      <Section title="Your value edits" hint="kept through every analysis">
        {edits.length === 0 ? (
          <p className="m-0 text-11 text-foreground-tertiary">
            None. Add or remove a value on the Fields tab.
          </p>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col border-t border-border">
            {edits.map(({ path, edit }) => {
              const field = ctrl.schema ? fieldAt(ctrl.schema.fields, path) : undefined;
              const seen = field?.values?.some((value) => value.value === edit.value) ?? false;
              return (
                <li
                  key={`${dotPath(path)}\u0000${edit.value}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 border-b border-border text-xs"
                >
                  <span className="font-mono text-11 text-foreground min-w-24">
                    {dotPath(path)}
                  </span>
                  <span
                    style={{
                      color: edit.kind === 'add' ? 'var(--color-primary)' : 'var(--color-warning)'
                    }}
                  >
                    {edit.kind === 'add' ? 'added' : 'removed'}
                  </span>
                  <span className="font-mono text-11 text-foreground-secondary">{edit.value}</span>
                  <span className="text-foreground-tertiary">
                    {edit.legacy
                      ? 'kept from an older analysis'
                      : edit.kind === 'add'
                        ? seen
                          ? 'also in the last sample'
                          : 'not in the last sample'
                        : seen
                          ? 'still in the last sample'
                          : 'not in the last sample'}
                  </span>
                  <span className="flex-1" />
                  <span className="text-foreground-tertiary">{formatRelativeTime(edit.at)}</span>
                  <button
                    type="button"
                    onClick={() => ctrl.editCuration({ kind: 'undoEdit', path, value: edit.value })}
                    className="h-6 px-2.5 rounded-md border border-[var(--color-border-control)] bg-background text-11 text-foreground-secondary hover:bg-hover"
                  >
                    Undo
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
};
