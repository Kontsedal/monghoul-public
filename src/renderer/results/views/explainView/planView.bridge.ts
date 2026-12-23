/**
 * Unwraps the plan table's signals (`explainView.planView.ts`) into the plain-value
 * `PlanViewController` the plan section draws, or `null` for a document with no plan model. The
 * commands are the module's own functions: they close over the controller's `ctx` and are stable
 * for the controller's life, so they need no wrapper. MongoDB's Compare candidates and Create
 * index are the Explain controller's, and `explainView.bridge.ts` adds them.
 */
import { useValue } from '@kontsedal/olas-react';
import type { PlanViewApi } from '@renderer/results/views/explainView/explainView.planView';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import { useMemo } from 'react';

export function usePlanViewBridge(api: PlanViewApi): PlanViewController | null {
  const summary = useValue(api.summary);
  const extras = useValue(api.extras);
  const roots = useValue(api.roots);
  const columns = useValue(api.columns);
  const rows = useValue(api.rows);
  const findings = useValue(api.findings);
  const readout = useValue(api.readout);
  const selectedId = useValue(api.selectedId);
  const selectedNode = useValue(api.selectedNode);
  const readoutNote = useValue(api.readoutNote);
  const panelOpen = useValue(api.panelOpen);
  const findingsOpen = useValue(api.findingsOpen);
  const filter = useValue(api.filter);
  const hasRaw = useValue(api.hasRaw);
  const history = useValue(api.history);
  const compare = useValue(api.compare);
  const colors = useValue(api.colors);
  const groups = useValue(api.groups);
  const stoppedEarly = useValue(api.stoppedEarly);
  const rejected = useValue(api.rejected);
  const shape = useValue(api.shape);
  const timeAvailable = useValue(api.timeAvailable);
  const time = useValue(api.time);
  const zoomId = useValue(api.zoomId);

  return useMemo<PlanViewController | null>(
    () =>
      summary === undefined
        ? null
        : {
            summary,
            extras,
            roots,
            columns,
            rows,
            findings,
            readout,
            selectedId,
            selectedNode,
            readoutNote,
            panelOpen,
            findingsOpen,
            filter,
            hasRaw,
            history,
            compare,
            colors,
            groups,
            stoppedEarly,
            rejected,
            shape,
            timeAvailable,
            time,
            zoomId,
            setShape: api.setShape,
            zoomTo: api.zoomTo,
            candidates: null,
            createIndex: null,
            select: api.select,
            toggle: api.toggle,
            move: api.move,
            first: api.first,
            last: api.last,
            right: api.right,
            left: api.left,
            openPanel: api.openPanel,
            closePanel: api.closePanel,
            setFilter: api.setFilter,
            toggleFindings: api.toggleFindings,
            showFinding: api.showFinding,
            copy: api.copy,
            copySql: api.copySql
          },
    [
      api,
      summary,
      extras,
      roots,
      columns,
      rows,
      findings,
      readout,
      selectedId,
      selectedNode,
      readoutNote,
      panelOpen,
      findingsOpen,
      filter,
      hasRaw,
      history,
      compare,
      colors,
      groups,
      stoppedEarly,
      rejected,
      shape,
      timeAvailable,
      time,
      zoomId
    ]
  );
}
