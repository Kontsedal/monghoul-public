/**
 * Who can move a tab's editor viewport, by tab id: the viewport twin of `codeStore.ts`, because
 * Monaco is uncontrolled and lives inside one component. The MCP review banner's method names call
 * banner, controller, `deps.editorBuffer.revealMatch`, then here.
 *
 * A module map rather than a ref: the banner and the editor are siblings with no common holder, and
 * the banner also renders in a detached window. The map is per webview, so a reveal for an editor
 * not in this window answers `false`. An editor registers on mount and must clear on unmount, or a
 * reveal would hit a disposed instance.
 */

/** Answers whether it actually moved: `false` for a needle the buffer no longer contains. */
type Revealer = (needle: string) => boolean;

const revealerByTab = new Map<string, Revealer>();

export function registerEditorRevealer(tabId: string, reveal: Revealer): void {
  revealerByTab.set(tabId, reveal);
}

/**
 * Takes the FUNCTION as well as the id, and drops the entry only if it is still the one being
 * unregistered. A tab moved between panels remounts its editor, and React can run the new
 * component's mount effect before the old one's cleanup — an unconditional `delete` there would
 * remove the live registration and leave the tab with no revealer at all.
 */
export function unregisterEditorRevealer(tabId: string, reveal: Revealer): void {
  if (revealerByTab.get(tabId) === reveal) revealerByTab.delete(tabId);
}

/**
 * `false` when this window has no editor for the tab (it is closed, in the builder, or open in
 * another window) and when the needle is not in the buffer. The caller cannot tell those apart on
 * purpose — both mean "the thing you asked to be shown is not on screen", which is what the
 * message a user sees has to say either way.
 */
export function revealInEditor(tabId: string, needle: string): boolean {
  const reveal = revealerByTab.get(tabId);
  if (!reveal || needle === '') return false;
  return reveal(needle);
}

/** Test-only: the suites share a module registry, and a leftover entry outlives its editor. */
export function clearEditorRevealersForTests(): void {
  revealerByTab.clear();
}

/**
 * The same registry pattern for INSERTING text at the cursor, used by the Schema modal's "Insert
 * into query". It answers for the query editor the user focused last, since the
 * modal sits over the whole window and has no tab of its own.
 */
type Inserter = (text: string) => boolean;

const inserterByTab = new Map<string, Inserter>();
let focusedTab: string | null = null;

export function registerEditorInserter(tabId: string, insert: Inserter): void {
  inserterByTab.set(tabId, insert);
}

export function unregisterEditorInserter(tabId: string, insert: Inserter): void {
  if (inserterByTab.get(tabId) === insert) inserterByTab.delete(tabId);
  if (focusedTab === tabId && !inserterByTab.has(tabId)) focusedTab = null;
}

/** Called when a query editor gains focus. */
export function noteEditorFocus(tabId: string): void {
  focusedTab = tabId;
}

/** True when some query editor in this window can take an insert. */
export function hasInsertTarget(): boolean {
  return focusedTab !== null && inserterByTab.has(focusedTab);
}

/** Insert `text` at the cursor of the query editor focused last. `false` when there is none. */
export function insertInLastEditor(text: string): boolean {
  const insert = focusedTab ? inserterByTab.get(focusedTab) : undefined;
  return insert ? insert(text) : false;
}

/**
 * A focus asked for a tab's editor: Browse opens or reuses a draft and
 * the editor takes the focus. A new tab's editor mounts later, so the ask waits for it.
 */
type Focuser = () => void;

const focuserByTab = new Map<string, Focuser>();
const focusWanted = new Set<string>();

/** An editor registers how to focus itself on mount; an ask that came first runs now. */
export function registerEditorFocuser(tabId: string, focus: Focuser): void {
  focuserByTab.set(tabId, focus);
  if (focusWanted.delete(tabId)) focus();
}

export function unregisterEditorFocuser(tabId: string, focus: Focuser): void {
  if (focuserByTab.get(tabId) === focus) focuserByTab.delete(tabId);
}

/** Focus the tab's editor now, or when it mounts in this window. */
export function requestEditorFocus(tabId: string): void {
  const focus = focuserByTab.get(tabId);
  if (focus) focus();
  else focusWanted.add(tabId);
}

/**
 * A place asked for in a tab's query editor, by its offset in the code. The aggregation builder's
 * Edit in Code Editor asks for the stage it was opened from. The code editor mounts
 * after the switch, so the ask waits for it, and `locate` reads the code the editor holds then:
 * the switch formats the code first, which moves every offset.
 */
type Locator = (code: string) => number | null;

const revealWanted = new Map<string, Locator>();

/** Ask the tab's next query editor to mount at the offset `locate` finds in its code. */
export function requestEditorReveal(tabId: string, locate: Locator): void {
  revealWanted.set(tabId, locate);
}

/** The ask a mounting query editor takes, once. */
export function takeEditorReveal(tabId: string): Locator | undefined {
  const locate = revealWanted.get(tabId);
  revealWanted.delete(tabId);
  return locate;
}
