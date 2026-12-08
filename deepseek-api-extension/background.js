const DEFAULT_BRIDGE_PORT = 62534;
let bridgeBusy = false;

function generateApiKey() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return "ds_ext_" + hex;
}

async function getConfig() {
  const data = await chrome.storage.local.get([
    "deepseekApiKey",
    "bridgePort",
    "apiGetUrl",
    "apiSendUrl"
  ]);
  let key = String(data.deepseekApiKey || "").trim();
  if (!key) {
    key = generateApiKey();
    await chrome.storage.local.set({ deepseekApiKey: key });
  }
  const port = Number(data.bridgePort) || DEFAULT_BRIDGE_PORT;
  return {
    apiKey: key,
    bridgePort: port,
    getUrl: String(data.apiGetUrl || "").trim(),
    sendUrl: String(data.apiSendUrl || "").trim()
  };
}

async function askDeepSeekTab(text) {
  const tabs = await chrome.tabs.query({ url: "https://chat.deepseek.com/*" });
  if (!tabs.length) {
    throw new Error("chat.deepseek.com ট্যাব খোলা নেই");
  }
  const tabId = tabs[0].id;
  const sendResp = await chrome.tabs.sendMessage(tabId, { action: "send", text });
  if (!sendResp?.success) {
    throw new Error("DeepSeek ইনপুট বক্স পাওয়া যায়নি বা লগইন করা নেই");
  }
  const ansResp = await chrome.tabs.sendMessage(tabId, { action: "getAnswer" });
  if (!ansResp?.answer) {
    throw new Error("DeepSeek থেকে উত্তর পাওয়া যায়নি");
  }
  return ansResp.answer;
}

async function syncWithLocalBridge() {
  if (bridgeBusy) return;
  const cfg = await getConfig();
  const baseUrl = `http://127.0.0.1:${cfg.bridgePort}`;
  try {
    const res = await fetch(`${baseUrl}/api/bridge/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({ apiKey: cfg.apiKey }),
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return;
    const job = await res.json();
    if (!job || !job.jobId || !job.prompt) return;
    bridgeBusy = true;
    try {
      const answer = await askDeepSeekTab(job.prompt);
      await fetch(`${baseUrl}/api/bridge/result`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`
        },
        body: JSON.stringify({ jobId: job.jobId, answer })
      });
    } catch (err) {
      await fetch(`${baseUrl}/api/bridge/result`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`
        },
        body: JSON.stringify({ jobId: job.jobId, error: String(err?.message || err) })
      }).catch(() => {});
    } finally {
      bridgeBusy = false;
    }
  } catch (_) {}
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "regenerateKey") {
    const newKey = generateApiKey();
    chrome.storage.local.set({ deepseekApiKey: newKey }, () => {
      sendResponse({ apiKey: newKey });
    });
    return true;
  }
  if (request.action === "getConfig") {
    getConfig().then(sendResponse);
    return true;
  }
});

setInterval(syncWithLocalBridge, 2000);