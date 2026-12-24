import { Button } from '@renderer/primitives/form/button';
import {
  panelWordsBad,
  type StepColors
} from '@renderer/results/views/explainView/planModel/planColor';
import type { PlanCompare } from '@renderer/results/views/explainView/planModel/planCompare';
import {
  candidateNote,
  countText,
  findingBody,
  isLongCondition,
  joinWords,
  misestimatePanelText,
  msText,
  ofText,
  shareText
} from '@renderer/results/views/explainView/planModel/planFormat';
import {
  keyRowsOf,
  type PanelRow,
  shellLinesOf,
  shellText
} from '@renderer/results/views/explainView/planModel/planPanel';
import { formatBytes } from '@renderer/utils/formatters';
import type { PlanFinding, PlanIndexProposal } from '@shared/providers/plan/planFindings';
import type {
  PlanBuffers,
  PlanCondition,
  PlanEngine,
  PlanExtra,
  PlanNode
} from '@shared/providers/plan/planModel';
import type React from 'react';
import { memo } from 'react';
import { MdAdd, MdClose, MdContentCopy } from 'react-icons/md';
import { PlanCode } from './planCode';
import { FindingMark } from './planFindingsStrip';
import { PLAN_GROUND, ShareBar } from './planGridCells';
import { groupSummaryOf, PlanGroupMembers } from './planGroupMembers';
import { PanelSection } from './planPanelSection';
import { TONE_TEXT } from './planTones';

/** What a copy button copies, in words: the statement or the command. */
const copyTitleOf = (sql: string) =>
  /^db\./.test(sql.trim())
    ? 'Copies the createIndex command for the MongoDB shell.'
    : /^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(sql.trim())
      ? 'Copies the CREATE INDEX statement.'
      : 'Copies the statement.';

/** A label and its value. */
type Pair = [string, string];

/** A node's buffers as words: `120 hit · 9 read`, the non-zero kinds only. */
function buffersWords(buffers: PlanBuffers | undefined): string | undefined {
  if (!buffers) return undefined;
  const parts: string[] = [];
  const add = (value: number | undefined, word: string) => {
    if (value) parts.push(`${countText(value)} ${word}`);
  };
  add(buffers.hit, 'hit');
  add(buffers.read, 'read');
  add(buffers.dirtied, 'dirtied');
  add(buffers.written, 'written');
  add(buffers.tempRead, 'temp read');
  add(buffers.tempWritten, 'temp written');
  return parts.length > 0 ? parts.join(' · ') : 'none';
}

/** The planner's and the run's other numbers of a step, less the ones the panel shows first. */
function plannerMetricsOf(node: PlanNode, shown: ReadonlySet<string>): Pair[] {
  const m = node.metrics;
  const out: Pair[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined && !shown.has(label)) out.push([label, value]);
  };
  if (m.totalMs !== undefined && m.loops !== 0) add('Total time', `${msText(m.totalMs)} ms`);
  if (m.costTotal !== undefined) {
    const self = m.costSelf === undefined ? '' : `, self ${countText(m.costSelf)}`;
    const share = m.costShare === undefined ? '' : ` (${shareText(m.costShare)})`;
    add('Planner cost', `${countText(m.costTotal)}${self}${share}`);
  }
  if (m.rowsEstimated !== undefined) {
    const words = misestimatePanelText(m.rowsEstimated, m.rowsActual, m.misestimate);
    add('Est. rows', `${countText(m.rowsEstimated)}${words ? `, ${words}` : ''}`);
  }
  add('Loops', m.loops === undefined ? undefined : countText(m.loops));
  add('Removed rows', m.rowsRemoved === undefined ? undefined : countText(m.rowsRemoved));
  if (!shown.has('Docs examined') && !shown.has('Rows read, then kept')) {
    add('Rows read', m.rowsRead === undefined ? undefined : countText(m.rowsRead));
  }
  if (m.workers) {
    add(
      'Workers',
      m.workers.launched === undefined
        ? `${countText(m.workers.planned)} planned`
        : `${countText(m.workers.launched)} launched of ${countText(m.workers.planned)} planned`
    );
  }
  add('Granules', m.granules ? ofText(m.granules) : undefined);
  add('Parts', m.parts ? ofText(m.parts) : undefined);
  return out;
}

/** A step's buffers, I/O, memory and disk. */
function ioMetricsOf(node: PlanNode): Pair[] {
  const m = node.metrics;
  // "~" as in the table and the bars.
  const about = node.approximate ? '~' : '';
  const out: Pair[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined) out.push([label, value]);
  };
  const own = buffersWords(m.buffers);
  add('Own buffers', own === undefined ? undefined : `${about}${own}`);
  add('Buffers with children', buffersWords(m.buffersTotal));
  add('I/O time', m.ioMs === undefined ? undefined : `${about}${msText(m.ioMs)} ms`);
  add('Bytes read', m.bytesRead === undefined ? undefined : formatBytes(m.bytesRead));
  add('Memory', m.memoryKb === undefined ? undefined : formatBytes(m.memoryKb * 1024));
  add('Disk', m.diskKb === undefined ? undefined : formatBytes(m.diskKb * 1024));
  return out;
}

/** The extras of a node by group, in the order the adapter gave them. */
function groupsOf(extras: readonly PlanExtra[]): Array<[string, PlanExtra[]]> {
  const groups = new Map<string, PlanExtra[]>();
  for (const extra of extras) groups.set(extra.group, [...(groups.get(extra.group) ?? []), extra]);
  return [...groups];
}

const extraValue = (extra: PlanExtra) =>
  `${typeof extra.value === 'number' ? countText(extra.value) : extra.value}${extra.unit ? ` ${extra.unit}` : ''}`;

/** The engine's own fields of a step, by its name. */
const ENGINE_FIELDS: Record<PlanEngine, string> = {
  postgresql: 'PostgreSQL fields',
  sqlite: 'SQLite fields',
  clickhouse: 'ClickHouse fields',
  mongodb: 'MongoDB fields'
};

const SECONDARY = { color: 'var(--color-foreground-secondary)' };

/**
 * The numbers as a grid: the label at the left in the secondary colour, the
 * value at the right in mono, and words under a value in sans. A share draws the table's bar.
 */
function NumberGrid({
  rows,
  testId,
  colors
}: {
  rows: readonly PanelRow[];
  testId?: string;
  /** The step's colour roles; the older plan's numbers in a compare have none. */
  colors?: StepColors | undefined;
}) {
  return (
    <dl
      // At most 28rem wide, so under a row of a wide table a value stays near its label.
      // Under 260 px of the panel's width a row stacks: the label, then the value and its share,
      // with no bar. A value never breaks inside a word or a number.
      className="grid grid-cols-1 gap-y-1 @[260px]:grid-cols-[minmax(0,auto)_minmax(0,1fr)] @[260px]:gap-x-4 @[260px]:gap-y-2 items-baseline max-w-[28rem]"
      {...(testId ? { 'data-testid': testId } : {})}
    >
      {rows.map((row, i) => (
        <div key={`${row.label}-${i}`} className="contents">
          <dt className="text-12 min-w-0" style={SECONDARY}>
            {row.label}
          </dt>
          <dd className="min-w-0 text-left @[260px]:text-right">
            <span className="flex flex-wrap items-center justify-start @[260px]:justify-end gap-x-2 min-w-0">
              {row.share !== undefined && (
                <span className="hidden @[260px]:flex w-12 shrink-0">
                  <ShareBar share={row.share} heat={colors?.heat} />
                </span>
              )}
              <span
                className="font-mono text-12 tabular-nums whitespace-nowrap"
                style={{ color: 'var(--color-foreground)' }}
              >
                {row.value}
              </span>
              {row.share !== undefined && (
                <span className="font-mono text-12 tabular-nums w-9 shrink-0" style={SECONDARY}>
                  {shareText(row.share)}
                </span>
              )}
            </span>
            {row.words && (
              <span
                className="block text-11 mt-0.5"
                style={panelWordsBad(row, colors) ? { color: TONE_TEXT.bad } : SECONDARY}
                data-tone={panelWordsBad(row, colors) ? 'bad' : undefined}
              >
                {row.words}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Label and value pairs as the grid's rows. */
const pairRows = (pairs: readonly Pair[]): PanelRow[] =>
  pairs.map(([label, value]) => ({ label, value }));

/**
 * The panel's header: the step's name, its mark when it has a finding, and the
 * close button on one row; under it the identifiers in mono and the plain phrase. It stays at the
 * top while the panel scrolls.
 */
function PanelHeader({
  node,
  mark,
  described,
  onClose
}: {
  node: PlanNode;
  mark: PlanFinding['type'] | undefined;
  described: boolean;
  onClose?: (() => void) | undefined;
}) {
  const join = joinWords(node.joinType);
  const relation = node.relation
    ? `${node.relation}${node.alias && node.alias !== node.relation ? ` ${node.alias}` : ''}`
    : undefined;
  const access = node.access ?? node.index;
  return (
    <div
      className="sticky top-0 z-10 flex flex-col gap-0.5 -mx-3 px-3 pt-3 pb-2 border-b"
      // A sticky header needs the ground it sits on. The plan's ground is a token in CSS, so a
      // theme switch and a custom theme reach it with no script.
      style={{ backgroundColor: PLAN_GROUND, borderColor: 'var(--color-border)' }}
      data-testid="plan-panel-header"
    >
      <div className="flex items-center gap-2 min-w-0">
        <h4
          className="text-13 font-semibold break-words min-w-0"
          style={{ color: 'var(--color-foreground)' }}
        >
          {node.kind}
          {join && (
            <span className="text-12 font-normal ml-2" style={SECONDARY}>
              {join}
            </span>
          )}
        </h4>
        {mark && <FindingMark type={mark} size={14} />}
        {onClose && (
          <span className="ml-auto shrink-0">
            <Button variant="ghost" size="xs" onClick={onClose} aria-label="Close the details">
              <MdClose size={14} aria-hidden />
            </Button>
          </span>
        )}
      </div>
      {/* The names from the query in the editor's syntax colours: the one place
          they take them, so the rows of a large plan stay calm. No index name is green. */}
      {(relation || access) && (
        <p className="text-11 font-mono break-all" style={SECONDARY} data-testid="plan-panel-ids">
          {relation && <span style={{ color: 'var(--plan-relation)' }}>{relation}</span>}
          {relation && access && ' · '}
          {access && <span style={{ color: 'var(--plan-index)' }}>{access}</span>}
        </p>
      )}
      {described && node.description && node.description !== node.kind && (
        <p className="text-12" style={SECONDARY}>
          {node.description}
        </p>
      )}
    </div>
  );
}

/** A finding of the step: its mark and title, its text, its statement with its notes, and actions. */
function FindingBlock({
  finding,
  onCopySql,
  onCreateIndex
}: {
  finding: PlanFinding;
  onCopySql: (sql: string) => void;
  onCreateIndex: ((proposal: PlanIndexProposal) => void) | null;
}) {
  // A sentence that says only what the title says is not drawn. The title is its
  // own line in semibold and the detail a paragraph under it in the secondary text, not a bold
  // lead-in that runs on into the plain text.
  const body = findingBody(finding);
  return (
    <li className="flex flex-col gap-2">
      <div className="flex items-start gap-2 text-12">
        <span className="mt-0.5">
          <FindingMark type={finding.type} size={14} />
        </span>
        <div className="flex flex-col gap-0.5 min-w-0">
          <p className="font-semibold break-words" style={{ color: 'var(--color-foreground)' }}>
            {finding.title}
          </p>
          {body && (
            <p className="break-words" style={SECONDARY} data-testid="plan-finding-body">
              {body}
            </p>
          )}
        </div>
      </div>
      {finding.actions.map((action) => {
        if (!action.sql) {
          // Advice with no statement, such as work_mem or a skip index: a line.
          return (
            <p
              key={action.label}
              className="text-12"
              style={SECONDARY}
              data-testid="plan-finding-advice"
            >
              {action.label}
            </p>
          );
        }
        const candidate = candidateNote(finding.ruleId, action);
        const sql = action.sql;
        return (
          <div key={action.label} className="flex flex-col gap-2">
            {action.why && (
              <p className="text-12" style={SECONDARY} data-testid="plan-action-why">
                {action.why}.
              </p>
            )}
            <PlanCode text={sql} label="command" onCopy={onCopySql} />
            {action.note && (
              <p className="text-12" style={SECONDARY}>
                {action.note}
              </p>
            )}
            {candidate && (
              <p className="text-12" style={SECONDARY} data-testid="plan-candidate-note">
                {candidate}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {/* Create index is the panel's one primary action. */}
              {onCreateIndex && action.createIndex && (
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => onCreateIndex(action.createIndex as PlanIndexProposal)}
                  data-testid="plan-create-index"
                >
                  <MdAdd size={12} aria-hidden />
                  Create index
                </Button>
              )}
              {/* A label wraps rather than runs past the panel. */}
              <Button
                variant="secondary"
                size="xs"
                className="max-w-full whitespace-normal text-left"
                onClick={() => onCopySql(sql)}
                title={copyTitleOf(sql)}
              >
                <MdContentCopy size={12} aria-hidden className="shrink-0" />
                {action.label}
              </Button>
            </div>
          </div>
        );
      })}
    </li>
  );
}

/**
 * The step's conditions, each in the code style: a MongoDB condition in the shell's style and
 * colours, a SQL condition as the server wrote it. One longer than about four lines (index bounds,
 * a large `$in`) sits in a closed section named by its label.
 */
function Conditions({
  conditions,
  engine,
  onCopy
}: {
  conditions: readonly PlanCondition[];
  engine: PlanEngine | undefined;
  onCopy: (text: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {conditions.map((condition, i) => {
        const lines = engine === 'mongodb' ? shellLinesOf(condition.text) : undefined;
        const text = lines ? shellText(lines) : condition.text;
        const code = (
          <PlanCode key="code" text={text} lines={lines} label={condition.label} onCopy={onCopy} />
        );
        return isLongCondition(condition, text) ? (
          <PanelSection key={`${condition.label}-${i}`} name={condition.label}>
            {code}
          </PanelSection>
        ) : (
          <div key={`${condition.label}-${i}`} className="flex flex-col gap-1 min-w-0">
            <span className="text-12" style={SECONDARY}>
              {condition.label}
            </span>
            {code}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The selected step's panel, in this order: the header with the
 * name, the mark and Close; the step's findings, the reason the panel is open; the numbers as a
 * grid; with a compare, the older plan's; the conditions in the code style; then closed sections
 * for the rest. 8 px within a group, 16 px between groups, and a hairline only above a section.
 * The section is a size container.
 */
export const PlanNodePanel = memo(function PlanNodePanel({
  node,
  findings,
  compare = null,
  onCopySql,
  onCreateIndex = null,
  engine,
  heading,
  onClose,
  colors,
  members,
  onSelectMember,
  stopped = false
}: {
  node: PlanNode;
  findings: readonly PlanFinding[];
  /** The step's colour roles. */
  colors?: StepColors | undefined;
  /** A group row's members, which its panel lists. */
  members?: readonly PlanNode[] | undefined;
  onSelectMember?: (id: string) => void;
  /** A Limit above the step stopped early. */
  stopped?: boolean;
  /** The older plan's numbers, while a compare is on. */
  compare?: PlanCompare | null;
  onCopySql: (sql: string) => void;
  /** MongoDB's Create index for a finding's index; null keeps a statement a copy. */
  onCreateIndex?: ((proposal: PlanIndexProposal) => void) | null;
  /** The plan's engine, for the words of its counts and its fields. */
  engine?: PlanEngine;
  /** A control above the header, such as the narrow panel's Back to plan. */
  heading?: React.ReactNode;
  /** Close the panel: the header's close button, beside the table and under the row. */
  onClose?: () => void;
}) {
  // A group's summary line says its count, time and rows, so its grid keeps the rest: Est. rows
  // and Loops.
  const key = keyRowsOf(node, engine, stopped).filter(
    (row) => !members || row.label === 'Est. rows' || row.label === 'Loops'
  );
  const shown = new Set(key.map((row) => row.label));
  if (shown.has('Rows read')) shown.add('Rows read, then kept');
  const planner = plannerMetricsOf(node, shown);
  const io = ioMetricsOf(node);
  // The step's findings in the order of the strip.
  const own = findings.filter((finding) => finding.nodeId === node.id);
  const before = compare?.before.get(node.id);
  const beforeKey = before ? keyRowsOf(before, engine) : [];
  const groups = groupsOf(node.extras);
  const fields = groups.reduce((sum, [, extras]) => sum + extras.length, 0);
  const mark = own.find((finding) => finding.type === 'warning')?.type ?? own[0]?.type;
  return (
    <section
      aria-label={`Details of ${node.kind}`}
      className="@container flex flex-col gap-4 min-w-0 px-3 pb-3"
      data-testid="plan-node-panel"
    >
      {heading && <div className="pt-3 -mb-2">{heading}</div>}
      <PanelHeader node={node} mark={mark} described={own.length === 0} onClose={onClose} />
      {members && (
        // The group's summary first, directly under the head.
        <p className="text-12 -mt-2" style={SECONDARY} data-testid="plan-group-summary">
          {groupSummaryOf(node, members.length)}
        </p>
      )}
      {own.length > 0 && (
        <ul className="flex flex-col gap-4" aria-label="Findings of this step">
          {own.map((finding) => (
            <FindingBlock
              key={finding.ruleId}
              finding={finding}
              onCopySql={onCopySql}
              onCreateIndex={onCreateIndex}
            />
          ))}
        </ul>
      )}
      {/* Previous before Current, as the table and the readout. */}
      {beforeKey.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="plan-node-before">
          <h5 className="text-12" style={SECONDARY}>
            In the older plan
          </h5>
          <NumberGrid rows={beforeKey} />
        </div>
      )}
      {key.length > 0 && beforeKey.length > 0 && (
        <h5 className="text-12 -mb-2" style={SECONDARY}>
          In this plan
        </h5>
      )}
      {key.length > 0 && <NumberGrid rows={key} testId="plan-node-metrics" colors={colors} />}
      {members && onSelectMember && (
        <PlanGroupMembers members={members} onSelect={onSelectMember} />
      )}
      {compare?.added.has(node.id) && (
        <p className="text-12" style={SECONDARY}>
          New in this plan: the older plan has no such step.
        </p>
      )}
      {node.conditions.length > 0 && (
        <Conditions conditions={node.conditions} engine={engine} onCopy={onCopySql} />
      )}
      {(planner.length > 0 || io.length > 0 || groups.length > 0) && (
        <div className="flex flex-col -mb-3" data-testid="plan-node-more">
          {planner.length > 0 && (
            <PanelSection name="Planner numbers" count={planner.length}>
              <NumberGrid rows={pairRows(planner)} />
            </PanelSection>
          )}
          {io.length > 0 && (
            <PanelSection name="Buffers and I/O" count={io.length}>
              <NumberGrid rows={pairRows(io)} />
            </PanelSection>
          )}
          {groups.length > 0 && (
            <PanelSection name={engine ? ENGINE_FIELDS[engine] : 'Fields'} count={fields}>
              <div className="flex flex-col gap-3">
                {groups.map(([group, extras]) => (
                  <div key={group} className="flex flex-col gap-2">
                    <h5
                      className="text-12 font-medium"
                      style={{ color: 'var(--color-foreground)' }}
                    >
                      {group}
                    </h5>
                    <NumberGrid
                      rows={extras.map((extra) => ({
                        label: extra.label,
                        value: extraValue(extra)
                      }))}
                    />
                  </div>
                ))}
              </div>
            </PanelSection>
          )}
        </div>
      )}
    </section>
  );
});
