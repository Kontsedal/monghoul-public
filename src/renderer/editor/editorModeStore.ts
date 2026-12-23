const modeByTab = new Map<string, 'code' | 'builder'>();

export function getEditorMode(tabId: string): 'code' | 'builder' {
  return modeByTab.get(tabId) || 'code';
}

export function setStoredEditorMode(tabId: string, mode: 'code' | 'builder') {
  modeByTab.set(tabId, mode);
}

export function deleteStoredEditorMode(tabId: string) {
  modeByTab.delete(tabId);
}
