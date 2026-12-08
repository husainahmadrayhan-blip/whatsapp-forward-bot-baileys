function getInputBox() {
  return (
    document.querySelector('textarea') ||
    document.querySelector('div[contenteditable="true"]')
  );
}

function sendMessage(text) {
  const input = getInputBox();
  if (!input) return false;
  input.focus();
  if (input.tagName === "TEXTAREA") {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set;
    if (nativeSetter) nativeSetter.call(input, text);
    else input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  setTimeout(() => {
    const sendBtn =
      document.querySelector('button[aria-label*="Send" i]') ||
      document.querySelector('div[role="button"][aria-label*="Send" i]') ||
      document.querySelector('button[type="submit"]');
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
    } else {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true
        })
      );
    }
  }, 400);
  return true;
}

function isGenerating() {
  const stopBtn = document.querySelector(
    'button[aria-label*="Stop" i], div[role="button"][aria-label*="Stop" i]'
  );
  return Boolean(stopBtn);
}

function getLastAnswer() {
  const selectors = [
    ".ds-markdown",
    '[data-message-author-role="assistant"]',
    '[class*="markdown"]'
  ];
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    if (nodes.length > 0) {
      const last = nodes[nodes.length - 1];
      const txt = (last.innerText || "").trim();
      if (txt) return txt;
    }
  }
  return null;
}

function checkLoginState() {
  const hasComposer = Boolean(getInputBox());
  const hasLoginPrompt = Boolean(
    document.querySelector('a[href*="login"], button[class*="login"]')
  );
  return {
    loggedIn: hasComposer && !hasLoginPrompt,
    hasComposer,
    url: window.location.href
  };
}

async function waitAndGetAnswer(maxWaitMs = 90000) {
  const start = Date.now();
  let lastText = "";
  let stableCount = 0;
  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 1000));
    const currentText = getLastAnswer();
    if (currentText && !isGenerating()) {
      if (currentText === lastText) {
        stableCount++;
        if (stableCount >= 2) return currentText;
      } else {
        lastText = currentText;
        stableCount = 0;
      }
    }
  }
  return lastText || getLastAnswer();
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "checkLogin") {
    sendResponse(checkLoginState());
    return true;
  }
  if (request.action === "send") {
    const ok = sendMessage(request.text);
    sendResponse({ success: ok });
    return true;
  }
  if (request.action === "getAnswer") {
    waitAndGetAnswer().then((answer) => {
      sendResponse({ answer });
    });
    return true;
  }
});