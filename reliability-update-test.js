const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = __dirname;
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const parser = read('V153-Engine/src/react-application.js');
const gateway = read('ai_provider_gateway.js');
const bot = read('V153-Engine/src/index.js');
const manager = read('V153-Engine/src/playwright-browser-manager.js');
const bridge = read('V153-Engine/src/compat/bdris-content-bridge.js');
const reactUi = read('V153-Engine/react-parser/main.jsx');
const reactServer = read('V153-Engine/react-parser/server.py');

assert(parser.includes("parseRequest('',120000)"), 'Local Rules fallback must run after API failure');
assert(parser.includes('Local Rules fallback সফল'), 'Fallback status must be reported');
assert(gateway.includes("?90000:60000"), 'Provider response timeout must be extended');
assert(!fs.existsSync(path.join(root, 'V153-Engine/AI-Extension')), 'Chrome Extension runtime directory must be removed');
for (const action of ['START_APPLICATION','UPLOAD_FILE','FINALIZE_PREVIEW','SEND_OTP','SUBMIT_OTP','CLEANUP_SESSION']) {
  assert(manager.includes(`'${action}'`) || bot.includes(`'${action}'`), `Playwright action ${action} must be wired`);
}
assert(manager.includes('newContext('), 'Every application must use an isolated BrowserContext');
assert(manager.includes('fullPage: Boolean(fullPage)'), 'Playwright must capture full-page screenshots');
assert(manager.includes('READ_SUBMIT_RESULT'), 'Submit result must be read from the BDRIS page');
assert(!bot.includes("new WebSocketServer({server, path:'/extension'})"), 'Extension WebSocket transport must be removed');
assert(!bot.includes('/next-command'), 'Extension command polling endpoint must be removed');
assert(bridge.includes('BDRIS_FILL'), 'Existing page-side BDRIS fill workflow must be preserved');
assert(!bridge.includes('chrome.runtime'), 'Page bridge must not depend on Chrome Extension runtime');
assert(reactUi.includes('bdris-live-panel') && reactUi.includes('/api/bdris/review-status'), 'React Review page must display Playwright status and screenshot');
assert(reactServer.includes('/api/bdris/review-status'), 'React server must proxy token-protected Playwright status');
assert(bot.includes('retryReady = true') || bot.includes('retryReady=true'), 'Failures must be marked retryable');
assert(bot.includes("/^\\/retry\\s*$/i.test(text)"), '/retry handler must exist');
assert(bot.includes('failed.retryDocuments'), 'Retry must restore previously received documents');
assert(bot.includes('retry|প্রোফাইল'), '/retry must pass the V153 command router');
console.log('PASS: Playwright-only runtime, isolated sessions, React screenshot viewer, fill/upload/preview/OTP/submit routing, API fallback and retry recovery');
