import { countArrayElements, scanObject } from './stageBodyScanner';

/** One `$facet` output: its name, and how many stages its sub-pipeline has when that can be read. */
export interface FacetBranch {
  name: string;
  /** `null` when the value is not an array literal the scanner can count. */
  stageCount: number | null;
}

/**
 * The branches of a `$facet` body, read from its text, or `null` when the body is not one object
 * literal. A collapsed `$facet` row cannot show its whole body on one line: for a two-branch
 * report that is a wall of brackets. The branch names and their lengths are what tell two facets
 * apart.
 */
export function readFacetBranches(body: string): FacetBranch[] | null {
  const scan = scanObject(body);
  if (!scan) return null;
  return scan.props.map((prop) => ({
    name: prop.key,
    stageCount: countArrayElements(body.slice(prop.valueStart, prop.valueEnd))
  }));
}

/** "byRegion 2 stages · totals 1 stage", the collapsed row's summary. */
export function facetSummary(branches: FacetBranch[]): string {
  return branches
    .map((b) =>
      b.stageCount === null
        ? b.name
        : `${b.name} ${b.stageCount} ${b.stageCount === 1 ? 'stage' : 'stages'}`
    )
    .join(' · ');
}
