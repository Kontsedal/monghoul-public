import {
  joinFields,
  relatedCollections
} from '@renderer/editor/mongodb/completion/relationshipCompletions';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import {
  type LookupFormKey,
  readLookupBody,
  writeLookupField
} from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/lookupFields';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { SchemaField } from '@shared/types';
import { Fragment, memo, useCallback, useMemo, useState } from 'react';
import { MdExpandMore, MdSwapHoriz } from 'react-icons/md';

interface LookupHelperProps {
  body: string;
  onChange: (body: string) => void;
  dbSchemas: DbSchema[];
  fieldPaths: string[];
  /** The collection the pipeline runs on, and the map's relationships that hold at this stage. */
  source?: string | null;
  relationshipHints?: readonly RelationshipHint[];
}

const NO_HINTS: readonly RelationshipHint[] = [];

/** Move the option the map names to the front, and say why it is there. */
function mapFirst(
  options: { value: string; label: string }[],
  value: string | undefined,
  shown: RelationshipHint['shown'] | undefined
): { value: string; label: string }[] {
  if (!value || !shown) return options;
  const index = options.findIndex((o) => o.value === value);
  if (index < 0) return options;
  const option = options[index]!;
  return [
    { value: option.value, label: `${option.label} · ${shown} reference` },
    ...options.filter((_, i) => i !== index)
  ];
}

/** The alias the stage template starts with. Picking a collection replaces it. */
const DEFAULT_ALIAS = 'joined';

const labelClass = 'block text-10 font-medium mb-0.5';
const labelStyle = { color: 'var(--color-foreground-tertiary)' };
const noteClass = 'px-2 pb-2 text-xs leading-snug m-0';
const noteStyle = { color: 'var(--color-foreground-secondary)' };

/**
 * A form over the four string fields of a `$lookup` body. It holds no copy of them: every render
 * reads them from the body (`lookupFields.ts`), and every edit writes one value back into the
 * body's text, so the code below keeps everything else as the user wrote it.
 */
export const LookupHelper = memo(
  ({
    body,
    onChange,
    dbSchemas,
    fieldPaths,
    source = null,
    relationshipHints = NO_HINTS
  }: LookupHelperProps) => {
    const [expanded, setExpanded] = useState(true);
    const reading = useMemo(() => readLookupBody(body), [body]);
    const fields = reading.values;

    // The collections the map relates to this one come first, strongest first, each saying so.
    const collectionOptions = useMemo(() => {
      const related = relatedCollections(source, relationshipHints);
      const options = dbSchemas.map((s) => ({ value: s.collectionName, label: s.collectionName }));
      if (related.length === 0) return options;
      const rank = (name: string) => {
        const i = related.findIndex((r) => r.collection === name);
        return i < 0 ? related.length : i;
      };
      return [...options]
        .sort((a, b) => rank(a.value) - rank(b.value))
        .map((o) => {
          const entry = related.find((r) => r.collection === o.value);
          return entry ? { ...o, label: `${o.label} · ${entry.hint.shown} reference` } : o;
        });
    }, [dbSchemas, source, relationshipHints]);

    const join = useMemo(
      () => joinFields(source, fields.from || null, relationshipHints),
      [source, fields.from, relationshipHints]
    );

    const localFieldOptions = useMemo(
      () =>
        mapFirst(
          fieldPaths.map((f) => ({ value: f, label: f })),
          join?.local,
          join?.hint.shown
        ),
      [fieldPaths, join]
    );

    const foreignFieldPaths = useMemo(() => {
      if (!fields.from) return [];
      const schema = dbSchemas.find((s) => s.collectionName === fields.from)?.schema;
      if (!schema) return [];
      const collect = (items: SchemaField[], prefix = ''): string[] => {
        const paths: string[] = [];
        for (const f of items) {
          const full = prefix ? `${prefix}.${f.name}` : f.name;
          paths.push(full);
          if (f.nested) paths.push(...collect(f.nested, full));
        }
        return paths;
      };
      return collect(schema.fields);
    }, [fields.from, dbSchemas]);

    const foreignFieldOptions = useMemo(
      () =>
        mapFirst(
          foreignFieldPaths.map((f) => ({ value: f, label: f })),
          join?.foreign,
          join?.hint.shown
        ),
      [foreignFieldPaths, join]
    );

    const handleFieldChange = useCallback(
      (key: LookupFormKey, value: string) => {
        let next = writeLookupField(body, key, value);
        // A new join is named after the collection it pulls in, until the user names it.
        if (next !== null && key === 'from' && (fields.as === '' || fields.as === DEFAULT_ALIAS)) {
          next = writeLookupField(next, 'as', value);
        }
        if (next !== null) onChange(next);
      },
      [body, fields.as, onChange]
    );

    return (
      <div className="@container border-b" style={{ borderColor: 'var(--color-border)' }}>
        {/* A disclosure, so it takes the foreground tiers. `--color-primary` is kept for "the thing
          you chose" and "what happens next". */}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="flex items-center gap-1 px-2 py-1 text-10 w-full text-left transition-colors text-foreground-secondary hover:text-foreground hover:bg-hover"
        >
          <MdSwapHoriz size={12} aria-hidden="true" />
          <span className="font-medium">Lookup Helper</span>
          <MdExpandMore
            size={12}
            aria-hidden="true"
            style={{ transform: expanded ? undefined : 'rotate(-90deg)' }}
          />
        </button>

        {expanded && !reading.ok && (
          <p className={noteClass} style={noteStyle} data-testid="lookup-not-object">
            The form works on a plain {'{ … }'} object. Fix the code below and the fields come back.
          </p>
        )}

        {expanded && reading.ok && (
          <>
            {/* Two columns only where two fit. */}
            <div className="px-2 pb-2 grid grid-cols-1 @min-[420px]:grid-cols-2 gap-x-2 gap-y-1.5">
              <div>
                <span className={labelClass} style={labelStyle}>
                  from
                </span>
                <Select
                  aria-label="from"
                  data-testid="lookup-from"
                  options={collectionOptions}
                  value={fields.from}
                  onChange={(v) => handleFieldChange('from', v)}
                  placeholder="collection"
                  selectSize="sm"
                  searchable
                />
              </div>

              <div>
                <span className={labelClass} style={labelStyle}>
                  as
                </span>
                <Input
                  aria-label="as"
                  data-testid="lookup-as"
                  value={fields.as}
                  onChange={(e) => handleFieldChange('as', e.target.value)}
                  placeholder="result field"
                  inputSize="sm"
                />
              </div>

              <div>
                <span className={labelClass} style={labelStyle}>
                  localField
                </span>
                {localFieldOptions.length > 0 ? (
                  <Select
                    aria-label="localField"
                    data-testid="lookup-localField"
                    options={localFieldOptions}
                    value={fields.localField}
                    onChange={(v) => handleFieldChange('localField', v)}
                    placeholder="field"
                    selectSize="sm"
                    searchable
                  />
                ) : (
                  <Input
                    aria-label="localField"
                    data-testid="lookup-localField"
                    value={fields.localField}
                    onChange={(e) => handleFieldChange('localField', e.target.value)}
                    placeholder="field"
                    inputSize="sm"
                  />
                )}
              </div>

              <div>
                <span className={labelClass} style={labelStyle}>
                  foreignField
                </span>
                {foreignFieldOptions.length > 0 ? (
                  <Select
                    aria-label="foreignField"
                    data-testid="lookup-foreignField"
                    options={foreignFieldOptions}
                    value={fields.foreignField}
                    onChange={(v) => handleFieldChange('foreignField', v)}
                    placeholder="field"
                    selectSize="sm"
                    searchable
                  />
                ) : (
                  <Input
                    aria-label="foreignField"
                    data-testid="lookup-foreignField"
                    value={fields.foreignField}
                    onChange={(e) => handleFieldChange('foreignField', e.target.value)}
                    placeholder="_id"
                    inputSize="sm"
                  />
                )}
              </div>
            </div>

            {reading.otherKeys.length > 0 && (
              <p className={noteClass} style={noteStyle} data-testid="lookup-other-keys">
                This stage also has{' '}
                {reading.otherKeys.map((key, i) => (
                  <Fragment key={key}>
                    {i > 0 && (i === reading.otherKeys.length - 1 ? ' and ' : ', ')}
                    <code className="font-mono">{key}</code>
                  </Fragment>
                ))}
                . The form changes only its four fields and keeps the rest as written.
              </p>
            )}
          </>
        )}
      </div>
    );
  }
);

LookupHelper.displayName = 'LookupHelper';
