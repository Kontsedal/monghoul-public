import {
  getStageDefinition,
  meetsMinVersion,
  QUICK_START_TEMPLATES
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';
import type React from 'react';

/** The first stage in a template the server cannot run, with the version it needs. */
function firstUnsupported(stages: Array<{ operator: string }>, serverVersion: string | undefined) {
  if (!serverVersion) return null;
  for (const { operator } of stages) {
    const min = getStageDefinition(operator)?.minVersion;
    if (min && !meetsMinVersion(serverVersion, min)) return { operator, min };
  }
  return null;
}

/**
 * The empty builder: one action, and the quick starts as a list that shows each one's stages.
 * The operator chain is what a user compares, so each row leads with it.
 */
export function EmptyPipeline({
  collectionName,
  serverVersion,
  addStage,
  onApplyTemplate
}: {
  collectionName: string;
  /** Templates holding a stage this server is too old for are shown and cannot be applied. */
  serverVersion?: string;
  /** The primary Add stage control. The menu owns its own button. */
  addStage: React.ReactNode;
  onApplyTemplate: (stages: Array<{ operator: string; body: string }>) => void;
}) {
  return (
    <div className="flex flex-col gap-3 max-w-[560px] py-2" data-testid="agg-empty-state">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-sm font-medium" style={{ color: 'var(--color-foreground)' }}>
          {collectionName ? (
            <>
              Build a pipeline on <span className="font-mono">{collectionName}</span>
            </>
          ) : (
            'Build a pipeline'
          )}
        </h3>
        <p className="m-0 text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
          Add the first stage, or start from one of these.
        </p>
      </div>
      <div>{addStage}</div>
      <ul
        className="m-0 p-0 list-none border rounded-lg overflow-hidden"
        style={{ borderColor: 'var(--color-border)' }}
        aria-label="Quick starts"
      >
        {QUICK_START_TEMPLATES.map((template, i) => {
          const chain = template.stages.map((s) => s.operator).join(' → ');
          const blocked = firstUnsupported(template.stages, serverVersion);
          return (
            <li
              key={template.label}
              className={i > 0 ? 'border-t' : undefined}
              style={{ borderColor: 'var(--color-border)' }}
            >
              <button
                type="button"
                onClick={() => onApplyTemplate(template.stages)}
                disabled={blocked !== null}
                className="w-full text-left px-3 py-2 flex flex-col gap-0.5 transition-colors enabled:hover:bg-hover disabled:cursor-not-allowed"
                data-testid={`agg-template-${i}`}
              >
                <span className="flex items-baseline gap-3 min-w-0">
                  <span
                    className="text-xs font-medium shrink-0"
                    style={{ color: 'var(--color-foreground)' }}
                  >
                    {template.label}
                  </span>
                  <span
                    className="text-11 font-mono truncate"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                    title={chain}
                  >
                    {chain}
                  </span>
                </span>
                <span className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
                  {blocked
                    ? `Needs MongoDB ${blocked.min} for ${blocked.operator}. This server runs ${serverVersion}.`
                    : template.description}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
