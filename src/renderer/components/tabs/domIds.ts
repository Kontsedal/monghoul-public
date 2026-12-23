/**
 * The two DOM ids that wire a tab to its panel, in one place because both sides must agree: the
 * `role="tab"` button's `aria-controls` names the panel and the `role="tabpanel"`'s
 * `aria-labelledby` names the tab, rendered in different folders, and a broken reference fails
 * silently. The tab's id alone makes both unique; the panel id is left out so a cross-panel move
 * keeps them.
 */
export const tabDomId = (tabId: string) => `tab-${tabId}`;

export const tabPanelDomId = (tabId: string) => `tabpanel-${tabId}`;
