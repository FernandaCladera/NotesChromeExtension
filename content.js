window.__readingCaptureSelection = window.__readingCaptureSelection || {
  text: "",
  updatedAt: 0
};

document.addEventListener("selectionchange", rememberSelection);
document.addEventListener("mouseup", rememberSelection);
document.addEventListener("keyup", rememberSelection);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "GET_SELECTED_TEXT") {
    return;
  }

  rememberSelection();
  sendResponse({
    selectedText: window.__readingCaptureSelection.text,
    updatedAt: window.__readingCaptureSelection.updatedAt
  });
});

function rememberSelection() {
  const selectedText = getCurrentSelection();

  if (selectedText) {
    window.__readingCaptureSelection = {
      text: selectedText,
      updatedAt: Date.now()
    };
  }
}

function getCurrentSelection() {
  return window.getSelection().toString().trim();
}
