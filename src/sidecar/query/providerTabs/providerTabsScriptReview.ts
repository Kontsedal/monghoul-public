/**
 * A script's review binding, out of the Run route: the script as one plan and
 * the subject that keeps its token apart from a Run's.
 */
import type { SqlRunPlan, SqlScriptPlan } from '../../providers/sql/run/sqlProviders';

/**
 * A script's review subject: a token of the tab's transaction and of a plain script each
 * runs only its own kind.
 */
export const scriptSubjectOf = (input: { session?: boolean }) =>
  input.session === true ? 'script-session' : 'script';

/** The strongest class of a script's statements: DDL, else a data change, else a read. */
function scriptClassOf(script: SqlScriptPlan): 'read' | 'dml' | 'ddl' {
  const classes = script.steps.map((step) => step.facts.statementClass);
  if (classes.includes('ddl')) return 'ddl';
  return classes.includes('dml') ? 'dml' : 'read';
}

/**
 * The script as one plan, for its review's binding: its whole text and place, its strongest class,
 * and destructive when one statement is. The subject keeps a script's token apart from a Run's.
 */
export function scriptReviewPlan(source: string, script: SqlScriptPlan): SqlRunPlan {
  return {
    text: source.slice(script.sourceStartUtf16, script.sourceEndUtf16),
    sourceStartUtf16: script.sourceStartUtf16,
    sourceEndUtf16: script.sourceEndUtf16,
    prefixUtf16: 0,
    facts: {
      statementClass: scriptClassOf(script),
      command: 'SCRIPT',
      destructive: script.steps.some((step) => step.facts.destructive)
    }
  };
}
