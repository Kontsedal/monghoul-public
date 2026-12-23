/**
 * The Findings view: what the last scan's sample showed, in two groups.
 *
 * Severity is marked once, on the group heading, and not on every row. Each
 * row says how much it looked at and ends in an action the app already has, so the view adds no
 * write path of its own. A hidden finding goes to "Show hidden", and a scan keeps it hidden.
 */

import { isCatalogMap } from '@renderer/features/databaseMap/databaseMap.sql';
import { findingAction } from '@renderer/features/databaseMap/findings/findingActions';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import type { DatabaseMapFinding, FindingGroup } from '@shared/databaseMap/databaseMap';
import {
  FINDING_GROUP,
  FINDING_GROUP_LABEL,
  FINDING_KIND_LABEL,
  findingSubject,
  findingText,
  scanDay
} from '@shared/databaseMap/databaseMapFindings';
import { MdClose, MdUndo, MdWarningAmber } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';

const GROUPS: FindingGroup[] = ['attention', 'info', 'newly-seen'];

function FindingRow({ finding, c }: { finding: DatabaseMapFinding; c: DatabaseMapBridge }) {
  const action = findingAction(finding);
  const subject = findingSubject(finding);
  return (
    // Wraps, so on a narrow panel the buttons go under the text rather than over its edge.
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 border-b border-border"
      data-testid={`finding-${finding.id}`}
    >
      <div className="grow basis-48 min-w-0 flex flex-col gap-0.5">
        <div className="flex items-baseline gap-x-2.5 min-w-0 flex-wrap">
          <span className="text-xs font-semibold min-w-0 break-words">
            {FINDING_KIND_LABEL[finding.kind]}
          </span>
          <span className="font-mono text-11 min-w-0 break-all">{subject}</span>
        </div>
        <p className="text-11 leading-snug text-foreground-secondary [overflow-wrap:anywhere]">
          {findingText(finding)}
        </p>
      </div>
      {action && !finding.hidden && (
        <Button
          variant="secondary"
          size="xs"
          className="shrink-0"
          onClick={() => c.runFindingAction(finding)}
        >
          {action.label}
        </Button>
      )}
      {finding.hidden ? (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          onClick={() => c.unhideFinding(finding.id)}
          title="Show this finding again"
        >
          <MdUndo size={13} />
          <span>Show again</span>
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          onClick={() => c.hideFinding(finding.id)}
          title="Hide this finding"
          aria-label={`Hide: ${FINDING_KIND_LABEL[finding.kind]} ${subject}`}
        >
          <MdClose size={13} />
        </Button>
      )}
    </li>
  );
}

function Empty({ c }: { c: DatabaseMapBridge }) {
  const collections = c.map?.collections.filter((col) => col.status === 'done').length ?? 0;
  const text = c.showHidden
    ? 'No finding is hidden.'
    : c.findingKind !== 'all'
      ? 'No finding of this kind.'
      : c.scanning
        ? 'Nothing yet. Findings appear as the scan reads each collection.'
        : `Nothing to report from the sample of ${collections} ${collections === 1 ? 'collection' : 'collections'}.`;
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <p className="text-xs text-foreground-secondary text-center max-w-sm">{text}</p>
    </div>
  );
}

function GroupHeading({
  group,
  count,
  c
}: {
  group: FindingGroup;
  count: number | null;
  c: DatabaseMapBridge;
}) {
  const baseline = c.history?.baseline;
  const earlier = (c.history?.snapshots ?? []).slice(1);
  return (
    <h3
      id={`findings-${group}`}
      className="flex flex-wrap items-center gap-2 px-4 pt-3.5 pb-1.5 text-10 font-mono uppercase text-foreground-tertiary"
    >
      {group === 'attention' && !c.showHidden && (
        <MdWarningAmber size={12} className="text-warning" aria-hidden="true" />
      )}
      <span className="font-semibold">
        {group === 'newly-seen' && baseline
          ? `Newly seen since the scan on ${scanDay(baseline.takenAt)}`
          : FINDING_GROUP_LABEL[group]}
      </span>
      {count !== null && <span>{count}</span>}
      {group === 'newly-seen' && earlier.length > 1 && baseline && (
        // Normal case, not upper: the choices are dates, which are data.
        <span className="normal-case font-sans">
          <Select
            selectSize="xs"
            aria-label="Compare with the scan on"
            options={earlier.map((s) => ({
              value: s.scanId,
              label: `${scanDay(s.takenAt)}, ${new Date(s.takenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            }))}
            value={baseline.scanId}
            onChange={(value) => c.setBaseline(value === earlier[0]?.scanId ? null : value)}
          />
        </span>
      )}
    </h3>
  );
}

/** What the "Newly seen" group says when it has nothing to list: not two scans yet. */
function NewlySeenNote({ c }: { c: DatabaseMapBridge }) {
  return (
    <p className="px-4 py-2 border-b border-border text-11 leading-snug text-foreground-secondary">
      {c.history?.baseline
        ? 'Nothing is newly seen since that scan.'
        : 'The next scan is compared with this one: new fields, new types and new collections show here.'}
    </p>
  );
}

export function FindingsView({ c }: { c: DatabaseMapBridge }) {
  const groups = GROUPS.map((group) => ({
    group,
    items: c.findings.filter((f) => FINDING_GROUP[f.kind] === group)
  })).filter((g) => g.items.length > 0 || g.group === 'newly-seen');
  // The "Newly seen" group with nothing in it still says why, but only in the plain list. A
  // PostgreSQL map keeps no earlier scan to compare with.
  const showNewlySeenNote =
    !c.showHidden && c.findingKind === 'all' && !!c.scan && !isCatalogMap(c.map);
  const visible = groups.filter(
    (g) => g.items.length > 0 || (g.group === 'newly-seen' && showNewlySeenNote)
  );
  if (visible.length === 0) return <Empty c={c} />;
  return (
    <main
      aria-label="Findings"
      className="flex-1 min-h-0 overflow-y-auto pt-1"
      data-testid="map-findings"
    >
      {visible.map(({ group, items }) => (
        <section key={group} aria-labelledby={`findings-${group}`}>
          <GroupHeading group={group} count={items.length > 0 ? items.length : null} c={c} />
          {items.length > 0 ? (
            <ul>
              {items.map((finding) => (
                <FindingRow key={finding.id} finding={finding} c={c} />
              ))}
            </ul>
          ) : (
            <NewlySeenNote c={c} />
          )}
        </section>
      ))}
    </main>
  );
}
