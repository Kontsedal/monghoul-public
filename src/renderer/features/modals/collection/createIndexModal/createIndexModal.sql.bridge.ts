/**
 * The SQL table's Create Index: unwraps `createSqlIndexController`'s signals into
 * MongoDB's view contract, with the engine's part in `sql`. The keys, the name and the footer are
 * the shared view's; the engine's options, its fields and the statement come from here.
 */
import { useValue } from '@kontsedal/olas-react';
import type { SqlCreateIndexApi } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import type {
  CreateIndexController,
  SqlIndexExtraField,
  SqlIndexOption
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { useMemo } from 'react';

export function useSqlCreateIndexBridge(api: SqlCreateIndexApi): CreateIndexController {
  const fields = useValue(api.fields);
  const columnNames = useValue(api.columnNames);
  const partitioned = useValue(api.partitioned);
  const name = useValue(api.name);
  const autoName = useValue(api.autoName);
  const unique = useValue(api.unique);
  const where = useValue(api.where);
  const method = useValue(api.method);
  const include = useValue(api.include);
  const concurrently = useValue(api.concurrently);
  const skipType = useValue(api.skipType);
  const skipTypeParameters = useValue(api.skipTypeParameters);
  const granularity = useValue(api.granularity);
  const buildExisting = useValue(api.buildExisting);
  const problems = useValue(api.dialog.problems);
  const readOnly = useValue(api.dialog.readOnly);
  const pending = useValue(api.dialog.pending);
  const preview = useValue(api.dialog.preview);
  const previewStale = useValue(api.dialog.previewStale);
  const hint = useValue(api.dialog.hint);
  const blocked = useValue(api.dialog.blocked);
  const note = useValue(api.dialog.note);
  const running = useValue(api.running);
  const buildSent = useValue(api.buildSent);
  const executing = useValue(api.dialog.executing);
  const factsLoaded = useValue(api.factsLoaded);

  return useMemo((): CreateIndexController => {
    const problem = (path: string) => problems.find((p) => p.path === path)?.message;
    const engine = api.engine;
    const btree = method === 'btree';
    const options: SqlIndexOption[] = [];
    if (engine !== 'clickhouse') {
      options.push({
        id: 'unique',
        label: 'Unique',
        description: 'Refuse a second row with the same key',
        checked: unique,
        disabled: engine === 'postgresql' && !btree,
        onChange: (checked) => api.unique.set(checked)
      });
    }
    if (engine === 'postgresql') {
      options.push({
        id: 'concurrently',
        label: 'Concurrently',
        description: partitioned
          ? 'A partitioned table cannot build an index concurrently.'
          : 'Build without blocking writes. Slower, and a failed build can leave an INVALID index.',
        checked: concurrently,
        // It waits for the table's facts: a partitioned table refuses it.
        disabled: partitioned || !factsLoaded,
        onChange: api.setConcurrently
      });
    }
    if (engine === 'clickhouse') {
      options.push({
        id: 'build',
        label: 'Build for existing data',
        description:
          'The index covers new data only. This builds it for the data the table has, which rewrites index files and can take long.',
        checked: buildExisting,
        onChange: (checked) => api.buildExisting.set(checked)
      });
    }
    const extraFields: SqlIndexExtraField[] = [];
    if (engine === 'postgresql') {
      extraFields.push({
        id: 'method',
        kind: 'select',
        label: 'Method',
        value: method,
        options: api.methods,
        onChange: (value) => api.setMethod(value as typeof method)
      });
      if (method === 'btree' || method === 'gist' || method === 'spgist') {
        extraFields.push({
          id: 'include',
          kind: 'text',
          label: 'Include columns',
          description: 'Columns stored in the index but not searched, separated by commas.',
          value: include,
          placeholder: 'total, status',
          ...(problem('include') ? { error: problem('include') } : {}),
          onChange: (value) => api.include.set(value)
        });
      }
    }
    if (engine === 'clickhouse') {
      extraFields.push(
        {
          id: 'skipType',
          kind: 'select',
          label: 'Type',
          value: skipType,
          options: [
            { value: 'minmax', label: 'minmax', description: 'Ranges of numbers and dates' },
            { value: 'set', label: 'set', description: 'Few distinct values' },
            { value: 'bloom_filter', label: 'bloom_filter', description: 'Equality and IN' },
            { value: 'ngrambf_v1', label: 'ngrambf_v1', description: 'LIKE on text' },
            { value: 'tokenbf_v1', label: 'tokenbf_v1', description: 'Words in text' }
          ],
          onChange: api.setSkipType
        },
        {
          id: 'skipTypeParameters',
          kind: 'text',
          label: 'Type parameters',
          value: skipTypeParameters,
          ...(skipType === 'minmax' ? {} : { placeholder: '' }),
          ...(problem('skipTypeParameters') ? { error: problem('skipTypeParameters') } : {}),
          onChange: (value) => api.skipTypeParameters.set(value)
        },
        {
          id: 'granularity',
          kind: 'number',
          label: 'Granularity',
          description: `Granules of the table per index block, from 1 to ${api.granularityMax}.`,
          value: granularity,
          ...(problem('granularity') ? { error: problem('granularity') } : {}),
          onChange: (value) => api.granularity.set(value)
        }
      );
    }
    const listed = new Set(columnNames);
    // A problem whose field the window does not show is listed above the statement, so Create
    // never stops with no reason on screen.
    const shown = (path: string) =>
      ['name', 'where', 'include', 'skipType', 'skipTypeParameters', 'granularity'].includes(
        path
      ) || /^keys\.\d+\.value$/.test(path);
    const otherProblems = problems.filter((p) => !shown(p.path)).map((p) => p.message);
    return {
      connectionName: api.connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,
      fields,
      addField: api.addField,
      removeField: api.removeField,
      updateFieldName: api.updateFieldName,
      toggleFieldOrder: api.toggleFieldOrder,
      moveFieldUp: (index) => api.move(index, -1),
      moveFieldDown: (index) => api.move(index, 1),
      availableFieldOptions: columnNames.map((column) => ({
        value: column,
        label: column,
        description: ''
      })),
      indexName: name,
      setIndexName: api.setName,
      defaultIndexName: engine === 'postgresql' ? '' : autoName,
      unique,
      setUnique: (value) => api.unique.set(value),
      sparse: false,
      setSparse: () => undefined,
      partialFilterExpression: '',
      setPartialFilterExpression: () => undefined,
      partialFilterError: null,
      collation: '',
      setCollation: () => {},
      collationError: null,
      previewKeys: null,
      previewOptions: null,
      // The build for the existing data runs after the index exists: the fields stay locked.
      isPending: pending || running,
      canSubmit: !pending && !running && !readOnly && !blocked,
      onSubmit: (event) => {
        event.preventDefault();
        void api.submit();
      },
      modalId: api.modalId,
      closeModal: api.closeModal,
      sql: {
        fieldPlaceholder: 'column or expression',
        orderToggle: engine === 'sqlite' || (engine === 'postgresql' && btree),
        expressionKeys: fields.map(
          (field) => field.field.trim() !== '' && !listed.has(field.field.trim())
        ),
        keyProblems: (() => {
          let filled = -1;
          return fields.map((field) => {
            if (field.field.trim() === '') return undefined;
            filled += 1;
            return problem(`keys.${filled}.value`);
          });
        })(),
        nameRequired: engine !== 'postgresql',
        nameDescription:
          engine === 'postgresql' ? 'Optional. The server names it when empty.' : 'Required.',
        ...(problem('name') ? { nameError: problem('name') } : {}),
        options,
        filter:
          engine === 'clickhouse'
            ? null
            : {
                label: 'Where',
                description: 'Only index the rows that match this condition.',
                placeholder: "status = 'active'",
                value: where,
                ...(problem('where') ? { error: problem('where') } : {}),
                onChange: (value) => api.where.set(value)
              },
        extraFields,
        otherProblems,
        preview,
        previewStale,
        hint,
        canDraft: !blocked,
        segments: [
          { label: api.connectionName },
          ...(api.target.providerId === 'sqlite' ? [] : [{ label: api.target.database }]),
          ...(api.target.providerId === 'postgresql' ? [{ label: api.target.schema }] : []),
          { label: api.target.table, highlight: true }
        ],
        fieldsTitle: 'Index Columns',
        addLabel: engine === 'clickhouse' ? 'Add Expression' : 'Add Column',
        onCopy: api.dialog.copy,
        note,
        readOnly,
        openAsDraft: () => {
          void api.dialog.openDraft().then((opened) => {
            if (opened) api.closeModal(api.modalId);
          });
        },
        running: executing || buildSent,
        stop: api.stop,
        stopDanger: engine === 'postgresql' && concurrently
      }
    };
  }, [
    api,
    fields,
    columnNames,
    partitioned,
    name,
    autoName,
    unique,
    where,
    method,
    include,
    concurrently,
    skipType,
    skipTypeParameters,
    granularity,
    buildExisting,
    problems,
    readOnly,
    pending,
    preview,
    previewStale,
    hint,
    blocked,
    note,
    running,
    buildSent,
    executing,
    factsLoaded
  ]);
}
