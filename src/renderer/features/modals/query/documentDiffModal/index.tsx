import { Button } from '@renderer/primitives/form/button';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import { getRawValue } from '@renderer/results/values/extendedJSONDisplay';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import type React from 'react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdSwapHoriz } from 'react-icons/md';

/** The Monaco pane, loaded with the pane rather than with the app shell. See `diffView.tsx`. */
const DiffView = lazy(() => import('./diffView').then((m) => ({ default: m.DiffView })));

type DocumentDiffModalProps = ModalPropsMap['document-diff'];

/** One side of the diff: its text and each field's label text. */
interface DiffEntry {
  json: string;
  labelOf: (field: string) => string | null;
  /** A SQL row with a cut value. */
  cut?: boolean;
}

/**
 * MongoDB's documents or a SQL result's rows, as one shape: the window has one path for
 * both engines. A row's JSON is already written with its exact values.
 */
function entriesOf(props: DocumentDiffModalProps): {
  entries: DiffEntry[];
  fields: string[];
  defaultLabel: string;
  sql: boolean;
  title: string;
} {
  if ('rows' in props) {
    return {
      entries: props.rows.map((row) => ({
        json: row.json,
        labelOf: (field) => row.labels[field] ?? null,
        cut: row.cut === true
      })),
      fields: props.labelFields.map((field) => field.value),
      defaultLabel: props.defaultLabel,
      sql: true,
      title: props.title ?? 'Row Diff'
    };
  }
  const fields = new Set<string>();
  for (const doc of props.documents) for (const key of Object.keys(doc)) fields.add(key);
  return {
    entries: props.documents.map((doc) => ({
      json: JSON.stringify(doc, null, 2),
      labelOf: (field) => {
        const val = doc[field];
        return val === undefined || val === null ? null : getRawValue(val);
      }
    })),
    // `_id` first.
    fields: Array.from(fields).sort((a, b) => {
      if (a === '_id') return -1;
      if (b === '_id') return 1;
      return a.localeCompare(b);
    }),
    defaultLabel: '_id',
    sql: false,
    title: 'Document Diff'
  };
}

export const DocumentDiffModal = (props: DocumentDiffModalProps): React.JSX.Element => {
  const {
    entries,
    fields: allFields,
    defaultLabel,
    sql,
    title
  } = useMemo(() => entriesOf(props), [props]);
  const [leftIdx, setLeftIdx] = useState(0);
  const [rightIdx, setRightIdx] = useState(Math.min(1, Math.max(0, entries.length - 1)));
  const [labelField, setLabelField] = useState(defaultLabel);
  const contentRef = useRef<HTMLDivElement>(null);
  const [isNarrow, setIsNarrow] = useState(false);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setIsNarrow(entry.contentRect.width < 600);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const labelFieldOptions: SelectOption[] = useMemo(
    () => [
      { value: '__row__', label: 'Row number' },
      ...allFields.map((f) => ({ value: f, label: f }))
    ],
    [allFields]
  );

  const getDocLabel = useCallback(
    (entry: DiffEntry, idx: number): string => {
      if (labelField === '__row__') return `Row ${idx + 1}`;
      const raw = entry.labelOf(labelField);
      if (raw === null) return `Row ${idx + 1}`;
      return raw.length > 48 ? `${raw.slice(0, 48)}\u2026` : raw;
    },
    [labelField]
  );

  /**
   * The two pickers, with `· Row N` appended wherever a label is not unique. Two documents can
   * share an `_id` (comparing two versions of one document is why this modal has a swap button),
   * and then both pickers would read alike. Only the colliding labels get the suffix, so the
   * useful part of a long `_id` is not pushed out of a narrow select.
   */
  const docOptions: SelectOption[] = useMemo(() => {
    const labels = entries.map((entry, idx) => getDocLabel(entry, idx));
    const counts = new Map<string, number>();
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    return labels.map((label, idx) => ({
      value: String(idx),
      label: (counts.get(label) ?? 0) > 1 ? `${label} · Row ${idx + 1}` : label
    }));
  }, [entries, getDocLabel]);

  const leftJSON = entries[leftIdx]?.json ?? '';
  const rightJSON = entries[rightIdx]?.json ?? '';
  // A cut value shows its start only: equal text does not prove equal rows.
  const partial = entries[leftIdx]?.cut === true || entries[rightIdx]?.cut === true;

  const handleSwap = useCallback(() => {
    setLeftIdx(rightIdx);
    setRightIdx(leftIdx);
  }, [leftIdx, rightIdx]);

  return (
    <Modal
      title={title}
      size="xl"
      fullHeight
      headerExtra={
        <>
          <span
            className="text-11"
            style={{
              color: 'var(--color-foreground-tertiary)',
              whiteSpace: 'nowrap'
            }}
          >
            Label
          </span>
          <div style={{ width: '150px' }}>
            <Select
              value={labelField}
              onChange={setLabelField}
              options={labelFieldOptions}
              selectSize="sm"
            />
          </div>
        </>
      }
    >
      <div
        ref={contentRef}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      >
        <div
          className="flex items-center gap-2 px-4 flex-shrink-0 flex-wrap"
          style={{ borderBottom: '1px solid var(--color-border)', minHeight: '44px' }}
        >
          <div style={{ flex: 1, minWidth: '120px' }}>
            <Select
              value={String(leftIdx)}
              onChange={(v) => setLeftIdx(Number(v))}
              options={docOptions}
              selectSize="sm"
            />
          </div>
          <Button variant="ghost" onClick={handleSwap} title={sql ? 'Swap rows' : 'Swap documents'}>
            <MdSwapHoriz size={16} />
          </Button>
          <div style={{ flex: 1, minWidth: '120px' }}>
            <Select
              value={String(rightIdx)}
              onChange={(v) => setRightIdx(Number(v))}
              options={docOptions}
              selectSize="sm"
            />
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0 }}>
          <Suspense
            fallback={
              <div
                style={{
                  height: '100%',
                  width: '100%',
                  backgroundColor: 'var(--color-background)'
                }}
              />
            }
          >
            <DiffView
              leftJSON={leftJSON}
              rightJSON={rightJSON}
              renderSideBySide={!isNarrow}
              partial={partial}
            />
          </Suspense>
        </div>
      </div>
    </Modal>
  );
};
