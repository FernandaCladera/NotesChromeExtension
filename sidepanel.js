const STORAGE_KEY = "readingItems";
const PENDING_SELECTIONS_KEY = "pendingSelections";
const EXPORT_HEADERS = ["id", "url", "title", "topic", "status", "note", "selectedTexts", "date"];

const elements = {
  pageTitle: document.getElementById("pageTitle"),
  pageUrl: document.getElementById("pageUrl"),
  topic: document.getElementById("topic"),
  status: document.getElementById("status"),
  savedNote: document.getElementById("savedNote"),
  note: document.getElementById("note"),
  snippetsList: document.getElementById("snippetsList"),
  saveButton: document.getElementById("saveButton"),
  exportButton: document.getElementById("exportButton"),
  exportExcelButton: document.getElementById("exportExcelButton"),
  clearButton: document.getElementById("clearButton"),
  message: document.getElementById("message"),
  itemsList: document.getElementById("itemsList")
};

let activeTab = null;
let selectedTexts = [];
let accumulatedNote = "";
let noteEntries = [];
let messageTimer = null;
let isDrainingPendingSelections = false;

document.addEventListener("DOMContentLoaded", async () => {
  await loadCurrentPage();
  await renderSavedItems();

  elements.saveButton.addEventListener("click", saveCurrentItem);
  elements.exportButton.addEventListener("click", exportCsv);
  elements.exportExcelButton.addEventListener("click", exportExcel);
  elements.clearButton.addEventListener("click", clearAllItems);
  chrome.tabs.onActivated.addListener(loadCurrentPage);
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "complete" && tabId === activeTab?.id) {
      loadCurrentPage();
    }
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[PENDING_SELECTIONS_KEY]) {
      addPendingSelectionsForActivePage();
    }
  });
});

async function loadCurrentPage() {
  activeTab = await getActivePageTab();

  if (!activeTab) {
    showMessage("No active tab found.", true);
    return;
  }

  elements.pageTitle.value = activeTab.title || "";
  elements.pageUrl.value = activeTab.url || "";

  const existingItem = await findItemByUrl(activeTab.url);
  if (existingItem) {
    elements.topic.value = existingItem.topic || "";
    elements.status.value = existingItem.status || "later";
    accumulatedNote = existingItem.note || "";
    noteEntries = splitNotes(accumulatedNote);
    elements.note.value = "";
    selectedTexts = Array.isArray(existingItem.selectedTexts) ? [...existingItem.selectedTexts] : [];
  } else {
    elements.topic.value = "";
    elements.status.value = "later";
    accumulatedNote = "";
    noteEntries = [];
    elements.note.value = "";
    selectedTexts = [];
  }

  renderAccumulatedNote();
  renderSelectedTexts();
  await addPendingSelectionsForActivePage();
}

async function getActivePageTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs.find((candidate) => candidate.id && isCaptureAllowedUrl(candidate.url));
  return tab || activeTab;
}

function isCaptureAllowedUrl(url) {
  return Boolean(url && /^(https?:|file:)/.test(url));
}

async function getSelectedText(tab) {
  const [pendingSelection] = await popPendingSelections(tab.url);

  if (pendingSelection) {
    return pendingSelection;
  }

  await ensureContentScript(tab.id);

  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTED_TEXT" });
    return response?.selectedText || await getSelectedTextByInjection(tab.id);
  } catch (error) {
    return getSelectedTextByInjection(tab.id);
  }
}

async function getSelectedTextByInjection(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const currentText = window.getSelection().toString().trim();
        const cached = window.__readingCaptureSelection || { text: "", updatedAt: 0 };

        if (currentText) {
          return { text: currentText, updatedAt: Date.now() };
        }

        return { text: cached.text || "", updatedAt: cached.updatedAt || 0 };
      },
      allFrames: true
    });
    return getBestSelectionResult(results);
  } catch (error) {
    return "";
  }
}

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "GET_SELECTED_TEXT" });
  } catch (error) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["content.js"]
      });
    } catch (injectionError) {
      return;
    }
  }
}

function getBestSelectionResult(results) {
  const selections = results
    .map((result) => result.result)
    .filter((selection) => selection?.text)
    .sort((first, second) => second.updatedAt - first.updatedAt);

  return selections[0]?.text || "";
}

async function addPendingSelectionsForActivePage() {
  if (!activeTab?.url || isDrainingPendingSelections) {
    return;
  }

  isDrainingPendingSelections = true;

  try {
    const pendingSelections = await popPendingSelections(activeTab.url);

    if (pendingSelections.length === 0) {
      return;
    }

    selectedTexts.push(...pendingSelections.map(normalizeSelectedSnippet));
    renderSelectedTexts();
    showMessage("Selection added");
  } finally {
    isDrainingPendingSelections = false;
  }
}

async function popPendingSelections(url) {
  const result = await chrome.storage.local.get({ [PENDING_SELECTIONS_KEY]: {} });
  const pendingSelections = result[PENDING_SELECTIONS_KEY] || {};
  const selections = Array.isArray(pendingSelections[url]) ? pendingSelections[url] : [];
  const cleanedSelections = selections.map((selection) => selection.trim()).filter(Boolean);

  if (cleanedSelections.length > 0) {
    delete pendingSelections[url];
    await chrome.storage.local.set({ [PENDING_SELECTIONS_KEY]: pendingSelections });
  }

  return cleanedSelections;
}

async function saveCurrentItem() {
  if (!activeTab) {
    showMessage("No active tab found.", true);
    return;
  }

  const items = await getStoredItems();
  const existingIndex = items.findIndex((item) => item.url === activeTab.url);
  const existingItem = existingIndex >= 0 ? items[existingIndex] : null;
  const noteDraft = elements.note.value.trim();
  const nextNoteEntries = [...noteEntries];

  if (noteDraft) {
    nextNoteEntries.push(noteDraft);
  }

  const note = combineNotes(nextNoteEntries);
  const item = {
    id: existingItem?.id || crypto.randomUUID(),
    url: activeTab.url || "",
    title: activeTab.title || "",
    topic: elements.topic.value.trim(),
    status: elements.status.value,
    note,
    selectedTexts: [...selectedTexts],
    date: new Date().toISOString()
  };

  if (existingIndex >= 0) {
    items[existingIndex] = item;
  } else {
    items.unshift(item);
  }

  await chrome.storage.local.set({ [STORAGE_KEY]: items });
  accumulatedNote = note;
  noteEntries = nextNoteEntries;
  elements.note.value = "";
  renderAccumulatedNote();
  showMessage("Saved");
  await renderSavedItems();
}

async function deleteItem(id) {
  const items = await getStoredItems();
  const nextItems = items.filter((item) => item.id !== id);
  await chrome.storage.local.set({ [STORAGE_KEY]: nextItems });

  if (activeTab && !nextItems.some((item) => item.url === activeTab.url)) {
    selectedTexts = [];
    accumulatedNote = "";
    noteEntries = [];
    elements.topic.value = "";
    elements.status.value = "later";
    elements.note.value = "";
    renderAccumulatedNote();
    renderSelectedTexts();
  }

  showMessage("Deleted");
  await renderSavedItems();
}

async function clearAllItems() {
  const confirmed = confirm("Clear all saved reading items?");
  if (!confirmed) {
    return;
  }

  await chrome.storage.local.set({ [STORAGE_KEY]: [] });
  selectedTexts = [];
  accumulatedNote = "";
  noteEntries = [];
  elements.topic.value = "";
  elements.status.value = "later";
  elements.note.value = "";
  renderAccumulatedNote();
  renderSelectedTexts();
  showMessage("Saved items cleared");
  await renderSavedItems();
}

async function exportCsv() {
  const items = await getStoredItems();

  if (items.length === 0) {
    showMessage("No saved items to export.", true);
    return;
  }

  const csv = [EXPORT_HEADERS, ...getExportRows(items)].map((row) => row.map(escapeCsvValue).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  await chrome.downloads.download({
    url,
    filename: `reading-capture-${new Date().toISOString().slice(0, 10)}.csv`,
    saveAs: false
  });

  setTimeout(() => URL.revokeObjectURL(url), 30000);
  showMessage("CSV exported");
}

async function exportExcel() {
  const items = await getStoredItems();

  if (items.length === 0) {
    showMessage("No saved items to export.", true);
    return;
  }

  const html = createExcelHtml([EXPORT_HEADERS, ...getExportRows(items)]);
  const blob = new Blob([html], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  await chrome.downloads.download({
    url,
    filename: `reading-capture-${new Date().toISOString().slice(0, 10)}.xls`,
    saveAs: false
  });

  setTimeout(() => URL.revokeObjectURL(url), 30000);
  showMessage("Excel exported");
}

async function findItemByUrl(url) {
  const items = await getStoredItems();
  return items.find((item) => item.url === url) || null;
}

async function getStoredItems() {
  const result = await chrome.storage.local.get({ [STORAGE_KEY]: [] });
  return Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
}

function renderSelectedTexts() {
  elements.snippetsList.replaceChildren();

  if (selectedTexts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No snippets added yet.";
    elements.snippetsList.append(empty);
    return;
  }

  selectedTexts.forEach((text, index) => {
    const snippet = document.createElement("article");
    snippet.className = "snippet";

    const snippetText = document.createElement("p");
    snippetText.className = "snippet-text";
    snippetText.textContent = text;

    const removeButton = document.createElement("button");
    removeButton.className = "remove-button";
    removeButton.type = "button";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => {
      selectedTexts.splice(index, 1);
      renderSelectedTexts();
    });

    snippet.append(snippetText, removeButton);
    elements.snippetsList.append(snippet);
  });

  elements.snippetsList.scrollTop = elements.snippetsList.scrollHeight;
}

function renderAccumulatedNote() {
  elements.savedNote.replaceChildren();
  elements.savedNote.classList.toggle("is-empty", noteEntries.length === 0);

  if (noteEntries.length === 0) {
    elements.savedNote.textContent = "No notes added yet.";
    return;
  }

  noteEntries.forEach((note, index) => {
    const noteRow = document.createElement("div");
    noteRow.className = "note-row";

    const noteText = document.createElement("span");
    noteText.className = "note-text";
    noteText.textContent = note;

    const removeButton = document.createElement("button");
    removeButton.className = "remove-button note-remove-button";
    removeButton.type = "button";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => removeNoteAt(index));

    noteRow.append(noteText, removeButton);
    elements.savedNote.append(noteRow);
  });

  elements.savedNote.scrollTop = elements.savedNote.scrollHeight;
}

async function removeNoteAt(index) {
  noteEntries.splice(index, 1);
  accumulatedNote = combineNotes(noteEntries);
  renderAccumulatedNote();
  await updateCurrentItemNote();
  showMessage("Note removed");
}

async function updateCurrentItemNote() {
  if (!activeTab?.url) {
    return;
  }

  const items = await getStoredItems();
  const existingIndex = items.findIndex((item) => item.url === activeTab.url);

  if (existingIndex < 0) {
    return;
  }

  items[existingIndex] = {
    ...items[existingIndex],
    note: accumulatedNote,
    date: new Date().toISOString()
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: items });
  await renderSavedItems();
}

function splitNotes(note) {
  return String(note || "")
    .split(/\n{2,}/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function combineNotes(entries) {
  return entries
    .map((entry) => entry.trim())
    .filter(Boolean)
    .join("\n\n");
}

async function renderSavedItems() {
  const items = await getStoredItems();
  elements.itemsList.replaceChildren();

  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No saved items yet.";
    elements.itemsList.append(empty);
    return;
  }

  for (const item of items) {
    elements.itemsList.append(createItemElement(item));
  }
}

function createItemElement(item) {
  const article = document.createElement("article");
  article.className = "item";

  const top = document.createElement("div");
  top.className = "item-top";

  const title = document.createElement("p");
  title.className = "item-title";
  title.textContent = item.title || "Untitled page";

  const deleteButton = document.createElement("button");
  deleteButton.className = "delete-button";
  deleteButton.type = "button";
  deleteButton.textContent = "Delete";
  deleteButton.addEventListener("click", () => deleteItem(item.id));

  top.append(title, deleteButton);

  const meta = document.createElement("p");
  meta.className = "item-meta";
  const topic = item.topic || "No topic";
  const count = normalizeSelectedTexts(item.selectedTexts).length;
  meta.textContent = `${topic} · ${item.status || "later"} · ${formatDate(item.date)} · ${count} snippets`;

  article.append(top, meta);
  return article;
}

function normalizeSelectedTexts(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeSelectedSnippet(text) {
  return String(text || "")
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("; ");
}

function getExportRows(items) {
  return items.map((item) => [
    item.id || "",
    item.url || "",
    item.title || "",
    item.topic || "",
    item.status || "",
    item.note || "",
    normalizeSelectedTexts(item.selectedTexts).join("; "),
    item.date || ""
  ]);
}

function escapeCsvValue(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function createExcelHtml(rows) {
  const tableRows = rows
    .map((row, rowIndex) => {
      const tag = rowIndex === 0 ? "th" : "td";
      const cells = row.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
  </head>
  <body>
    <table>${tableRows}</table>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showMessage(text, isError = false) {
  clearTimeout(messageTimer);
  elements.message.textContent = text;
  elements.message.style.color = isError ? "#b42318" : "#047857";

  messageTimer = setTimeout(() => {
    elements.message.textContent = "";
  }, 2200);
}

function formatDate(value) {
  if (!value) {
    return "";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}
