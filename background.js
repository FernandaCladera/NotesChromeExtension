chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.contextMenus.create({
    id: "reading-capture-add-selection",
    title: "Add selection to Reading Capture",
    contexts: ["selection"]
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "reading-capture-add-selection" || !info.selectionText || !tab?.url) {
    return;
  }

  const pendingSelections = await getPendingSelections();
  const existing = pendingSelections[tab.url] || [];
  pendingSelections[tab.url] = [...existing, info.selectionText.trim()].filter(Boolean);
  await chrome.storage.local.set({ pendingSelections });
});

async function getPendingSelections() {
  const result = await chrome.storage.local.get({ pendingSelections: {} });
  return result.pendingSelections && typeof result.pendingSelections === "object"
    ? result.pendingSelections
    : {};
}
