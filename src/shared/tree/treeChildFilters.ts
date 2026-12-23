/**
 * The rules that hide or show a container's children in the connection tree. A child shows only
 * when every rule over it does: the connection's database rule, MongoDB's every-database rule and
 * the per-container `childFilters`. Hide and Show Again go through `uiState.setTreeVisibility`.
 */
import { type FilterMode, isVisibleUnderFilter, type TreeChildFilter } from '../connectionTypes';

export type { FilterMode, TreeChildFilter } from '../connectionTypes';

/** The longest name and path segment a rule takes. */
export const TREE_FILTER_NAME_MAX = 255;
/** The most names one rule holds, as the database filter (`FILTERED_DATABASES_MAX`). */
export const TREE_FILTER_NAMES_MAX = 1000;
/** The most child rules a connection holds. */
export const TREE_FILTER_RULES_MAX = 1000;
/** The deepest container a rule names: a PostgreSQL schema. */
export const TREE_FILTER_PATH_MAX = 2;

/** A connection's whole tree filter. A SQL connection has no every-database rule. */
export interface TreeFilter {
  dbFilterMode?: FilterMode | undefined;
  filteredDatabases?: string[] | undefined;
  collectionFilterMode?: FilterMode | undefined;
  filteredCollections?: string[] | undefined;
  childFilters?: TreeChildFilter[] | undefined;
}

/**
 * One Hide or Show Again; `listed` is what the server listed, for hiding an `allow` rule's last
 * name.
 */
export interface TreeVisibilityChange {
  action: 'hide' | 'show';
  path: string[];
  name: string;
  listed: string[];
}

/** A change would hold more names or rules than the bounds allow. */
export class TreeFilterLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TreeFilterLimitError';
  }
}

const samePath = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((segment, index) => segment === b[index]);

/** The child rule of the container at `path`, or undefined. */
export function childFilterOf(
  rules: readonly TreeChildFilter[] | undefined,
  path: readonly string[]
): TreeChildFilter | undefined {
  return rules?.find((rule) => samePath(rule.path, path));
}

/** Whether MongoDB's every-database rule hides a collection of the database at `path`. */
export function hiddenByEveryDatabaseRule(
  filter: TreeFilter,
  path: readonly string[],
  name: string
): boolean {
  return (
    path.length === 1 &&
    !isVisibleUnderFilter(name, filter.collectionFilterMode, filter.filteredCollections)
  );
}

/** Whether the tree shows the child `name` of the container at `path` (`[]` is the connection). */
export function isChildVisible(filter: TreeFilter, path: readonly string[], name: string): boolean {
  if (path.length === 0) {
    return isVisibleUnderFilter(name, filter.dbFilterMode, filter.filteredDatabases);
  }
  if (hiddenByEveryDatabaseRule(filter, path, name)) return false;
  const rule = childFilterOf(filter.childFilters, path);
  return !rule || isVisibleUnderFilter(name, rule.mode, rule.names);
}

/** One container's rule: its mode and its names. */
export interface Rule {
  mode: FilterMode;
  names: string[];
}

/** Hide a name; an `allow` rule left empty would show everything, so it turns into `ignore`. */
function hideIn(rule: Rule, name: string, listed: readonly string[]): Rule {
  if (rule.mode === 'ignore') {
    return rule.names.includes(name) ? rule : { mode: 'ignore', names: [...rule.names, name] };
  }
  if (rule.names.length === 0) return { mode: 'ignore', names: [name] };
  if (!rule.names.includes(name)) return rule;
  const rest = rule.names.filter((one) => one !== name);
  if (rest.length > 0) return { mode: 'allow', names: rest };
  return { mode: 'ignore', names: [...new Set([...listed, name])] };
}

/** The rule with `name` shown: an `ignore` rule loses it, a non-empty `allow` rule takes it. */
function showIn(rule: Rule, name: string): Rule {
  if (rule.mode === 'ignore') {
    return rule.names.includes(name)
      ? { mode: 'ignore', names: rule.names.filter((one) => one !== name) }
      : rule;
  }
  if (rule.names.length === 0 || rule.names.includes(name)) return rule;
  return { mode: 'allow', names: [...rule.names, name] };
}

/** The rules that filter something: a rule with no name is no filter in either mode. */
export function dropEmptyRules(rules: readonly TreeChildFilter[]): TreeChildFilter[] {
  return rules.filter((rule) => rule.names.length > 0);
}

function checkNames(names: readonly string[]): void {
  if (names.length > TREE_FILTER_NAMES_MAX) {
    throw new TreeFilterLimitError(
      `A list can hold at most ${TREE_FILTER_NAMES_MAX} names. Edit the connection's filter.`
    );
  }
}

/** The connection's rule after a change of one of its databases. */
function changeRoot(filter: TreeFilter, change: TreeVisibilityChange): TreeFilter {
  const before: Rule = {
    mode: filter.dbFilterMode ?? 'ignore',
    names: filter.filteredDatabases ?? []
  };
  const after =
    change.action === 'hide'
      ? hideIn(before, change.name, change.listed)
      : showIn(before, change.name);
  if (after === before) return filter;
  checkNames(after.names);
  return { ...filter, dbFilterMode: after.mode, filteredDatabases: after.names };
}

/** A Show Again of a collection the every-database rule hides changes that rule too. */
export function changeTreeVisibility(filter: TreeFilter, change: TreeVisibilityChange): TreeFilter {
  if (change.path.length === 0) return changeRoot(filter, change);
  const rules = filter.childFilters ?? [];
  const current = childFilterOf(rules, change.path);
  const before: Rule = current ?? { mode: 'ignore', names: [] };
  const after =
    change.action === 'hide'
      ? hideIn(before, change.name, change.listed)
      : showIn(before, change.name);
  let next: TreeFilter = filter;
  if (after !== before) {
    checkNames(after.names);
    const rule: TreeChildFilter = { path: [...change.path], mode: after.mode, names: after.names };
    const replaced = current
      ? rules.map((one) => (one === current ? rule : one))
      : [...rules, rule];
    const kept = dropEmptyRules(replaced);
    if (kept.length > TREE_FILTER_RULES_MAX) {
      throw new TreeFilterLimitError(
        `A connection can hold at most ${TREE_FILTER_RULES_MAX} rules. Show some objects again.`
      );
    }
    next = { ...filter, childFilters: kept };
  }
  if (change.action === 'show' && hiddenByEveryDatabaseRule(next, change.path, change.name)) {
    const every = showIn(
      { mode: next.collectionFilterMode ?? 'ignore', names: next.filteredCollections ?? [] },
      change.name
    );
    checkNames(every.names);
    next = { ...next, collectionFilterMode: every.mode, filteredCollections: every.names };
  }
  return next;
}

const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= TREE_FILTER_NAME_MAX;

/** Stored rules sanitised: bad entries dropped, names unique and bounded, one rule per path. */
export function normalizeChildFilters(value: unknown): TreeChildFilter[] {
  if (!Array.isArray(value)) return [];
  const rules: TreeChildFilter[] = [];
  for (const entry of value) {
    if (rules.length >= TREE_FILTER_RULES_MAX) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const { path, mode, names } = entry as Partial<Record<keyof TreeChildFilter, unknown>>;
    if (!Array.isArray(path) || path.length < 1 || path.length > TREE_FILTER_PATH_MAX) continue;
    if (!path.every(isName)) continue;
    if (mode !== 'ignore' && mode !== 'allow') continue;
    if (!Array.isArray(names)) continue;
    const kept = [...new Set(names.filter(isName))].slice(0, TREE_FILTER_NAMES_MAX);
    if (kept.length === 0 || childFilterOf(rules, path as string[])) continue;
    rules.push({ path: [...(path as string[])], mode, names: kept });
  }
  return rules;
}

/** The rule at `path`, or an empty `ignore` rule. */
export function ruleAt(filter: TreeFilter, path: readonly string[]): Rule {
  if (path.length === 0) {
    return { mode: filter.dbFilterMode ?? 'ignore', names: filter.filteredDatabases ?? [] };
  }
  const rule = childFilterOf(filter.childFilters, path);
  return rule ? { mode: rule.mode, names: rule.names } : { mode: 'ignore', names: [] };
}

/** The filter with the container's rule replaced; an empty child rule is dropped. */
function withRule(filter: TreeFilter, path: readonly string[], rule: Rule): TreeFilter {
  checkNames(rule.names);
  if (path.length === 0) {
    return { ...filter, dbFilterMode: rule.mode, filteredDatabases: [...rule.names] };
  }
  const rules = (filter.childFilters ?? []).filter((one) => !samePath(one.path, path));
  const next = [...rules, { path: [...path], mode: rule.mode, names: [...rule.names] }];
  const kept = dropEmptyRules(next);
  if (kept.length > TREE_FILTER_RULES_MAX) {
    throw new TreeFilterLimitError(
      `A connection can hold at most ${TREE_FILTER_RULES_MAX} rules. Show some objects again.`
    );
  }
  return { ...filter, childFilters: kept };
}

/** The rule in the other mode, showing the same children; unlisted names drop. */
export function changeRuleMode(
  filter: TreeFilter,
  path: readonly string[],
  mode: FilterMode,
  listed: readonly string[]
): TreeFilter {
  const rule = ruleAt(filter, path);
  if (rule.mode === mode) return filter;
  const visible = (name: string) => isVisibleUnderFilter(name, rule.mode, rule.names);
  const names = mode === 'allow' ? listed.filter(visible) : listed.filter((name) => !visible(name));
  return withRule(filter, path, { mode, names: [...new Set(names)] });
}

/** Every child of the container shows: its rule is empty, in its own mode. */
export function showAllIn(filter: TreeFilter, path: readonly string[]): TreeFilter {
  return withRule(filter, path, { mode: ruleAt(filter, path).mode, names: [] });
}

/** Hide every listed child. */
export function hideAllIn(
  filter: TreeFilter,
  path: readonly string[],
  listed: readonly string[]
): TreeFilter {
  const rule = ruleAt(filter, path);
  const before = rule.mode === 'ignore' ? rule.names : [];
  return withRule(filter, path, { mode: 'ignore', names: [...new Set([...before, ...listed])] });
}

/** A typed name shows as a row whether or not the server lists it. */
export function addRuleName(filter: TreeFilter, path: readonly string[], name: string): TreeFilter {
  const rule = ruleAt(filter, path);
  if (rule.names.includes(name)) return filter;
  return withRule(filter, path, { mode: rule.mode, names: [...rule.names, name] });
}

/** A name taken out of the container's rule, such as one the server no longer lists. */
export function removeRuleName(
  filter: TreeFilter,
  path: readonly string[],
  name: string
): TreeFilter {
  const rule = ruleAt(filter, path);
  if (!rule.names.includes(name)) return filter;
  return withRule(filter, path, { mode: rule.mode, names: rule.names.filter((n) => n !== name) });
}
