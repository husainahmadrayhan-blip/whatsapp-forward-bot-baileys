'use strict';
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

// One Chromium process, isolated BrowserContext per application.
class PlaywrightSessionManager {
  constructor(options = {}) {
    this.url = options.url || process.env.BDRIS_APPLICATION_URL || 'https://bdris.gov.bd/br/application';
    // Keep the React-assisted flow from opening a new visible Chromium window by default.
    // An explicit PW_HEADLESS=false can still be used for local debugging.
    this.headless = String(options.headless ?? process.env.PW_HEADLESS ?? 'true') === 'true';
    this.contentScript = options.contentScript || path.join(__dirname, 'playwright', 'content.js');
    this.browser = null;
    this.sessions = new Map();
    this.maxSessions = Math.max(1, Number(process.env.PW_MAX_SESSIONS || 4));
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : async () => {};
  }
  async startBrowser() {
    if (!this.browser || !this.browser.isConnected()) {
      const { chromium } = require('playwright');
      this.browser = await chromium.launch({ headless: this.headless, args: ['--disable-dev-shm-usage'] });
      this.browser.on('disconnected', () => { this.browser = null; });
    }
    return this.browser;
  }
  async create({ applicationId, profileId, sessionId, data, addressType = 'BIRTHPLACE', url } = {}) {
    if (!applicationId) throw new Error('applicationId is required');
    const id = String(applicationId);
    if (this.sessions.has(id)) throw new Error('APPLICATION_ALREADY_RUNNING');
    if (this.sessions.size >= this.maxSessions) throw new Error('PLAYWRIGHT_CAPACITY_REACHED');
    const browser = await this.startBrowser();
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const rec = { applicationId:id, profileId:String(profileId || crypto.randomUUID()), sessionId:String(sessionId || crypto.randomUUID()), context, page, createdAt:new Date().toISOString(), status:'starting', lastError:'', applicationJson:data || null, addressType, events:[], documentReady:false };
    this.sessions.set(id, rec);
    // Runtime shim is installed before every document navigation.
    await context.addInitScript(() => {
      const listeners = [];
      window.__pwRuntimeListeners = listeners;
      window.__pwRuntimeDispatch = async msg => {
        for (const fn of [...listeners]) {
          const result = await new Promise(resolve => {
            let done = false;
            const send = value => { if (!done) { done = true; resolve(value); } };
            try {
              const r = fn(msg, {}, send);
              if (r && typeof r.then === 'function') r.then(send, e => send({ok:false,error:e.message}));
              else if (r !== true && r !== undefined) send(r);
              else if (r === undefined) setTimeout(() => send({ok:true}), 0);
            } catch (e) { send({ok:false,error:e.message}); }
          });
          if (result !== undefined) return result;
        }
        return {ok:false,error:'NO_CONTENT_LISTENER'};
      };
      window.chrome = window.chrome || {};
      window.chrome.runtime = {
        onMessage: { addListener(fn) { if (!listeners.includes(fn)) listeners.push(fn); } },
        sendMessage(msg, callback) {
          const p = window.__pwHostMessage ? window.__pwHostMessage(msg) : Promise.resolve({ok:true});
          if (typeof callback === 'function') p.then(callback, e => callback({ok:false,error:e.message}));
          return p;
        }
      };
    });
    await page.exposeFunction('__pwHostMessage', async msg => this._handleRuntime(rec, msg));
    page.on('pageerror', e => { rec.lastError = String(e.message || e).slice(0,500); });
    page.on('domcontentloaded', async () => {
      try {
        if (!rec.closed && !page.isClosed() && await page.locator('body').count()) {
          await page.addScriptTag({ path:this.contentScript }).catch(() => {});
          if (rec.applicationJson && rec.addressType === 'ALL' && rec.events.some(e => e.status === 'office-next')) {
            await this.dispatch(id, { type:'BDRIS_FILL', data: rec.applicationJson, addressType: 'ALL' }).catch(() => {});
          }
        }
      } catch (_) {}
    });
    try {
      await page.goto(url || this.url, { waitUntil:'domcontentloaded', timeout:60000 });
      await page.addScriptTag({ path:this.contentScript });
      rec.status = 'ready';
      if (data) {
        const result = await this.dispatch(id, { type:'BDRIS_FILL', data, addressType });
        if (result?.ok === false) throw new Error(result.error || 'BDRIS_FILL_NOT_ACCEPTED');
      }
      return this.view(rec);
    } catch (e) {
      rec.status = 'error'; rec.lastError = e.message;
      await this.close(id);
      throw e;
    }
  }
  async _handleRuntime(rec, msg) {
    const event = { type:String(msg?.type || 'UNKNOWN'), at:new Date().toISOString() };
    if (msg?.type === 'BDRIS_OFFICE_NEXT_CLICKED') {
      rec.applicationJson = msg.data || rec.applicationJson;
      rec.addressType = 'ALL';
      rec.events.push({...event, status:'office-next'});
      // BDRIS may navigate after the click. The page-level listener reinjects the script.
      return {ok:true,queued:true};
    }
    if (msg?.type === 'BDRIS_DOCUMENT_READY') {
      rec.documentReady = true;
      rec.status = 'waiting-for-documents';
      rec.events.push({...event, status:'document-ready'});
      await this.onEvent({applicationId:rec.applicationId,profileId:rec.profileId,sessionId:rec.sessionId,type:'BDRIS_DOCUMENT_READY'});
      return {ok:true,received:true};
    }
    if (msg?.type === 'BDRIS_STAGE_ERROR') {
      rec.lastError = String(msg.message || 'stage error').slice(0,1000);
      rec.status = 'error';
      rec.events.push({...event,status:'error',stage:String(msg.stage||''),message:rec.lastError});
      await this.onEvent({applicationId:rec.applicationId,profileId:rec.profileId,sessionId:rec.sessionId,type:'BDRIS_STAGE_ERROR',stage:msg.stage,message:rec.lastError});
      return {ok:true};
    }
    if (msg?.type === 'BDRIS_FLOW_TRACE') {
      rec.events.push({...event,status:'trace'});
      if (rec.events.length > 100) rec.events.splice(0,rec.events.length-100);
      return {ok:true};
    }
    if (msg?.type === 'BDRIS_HTTP_KEEPALIVE') return {ok:true,mode:'playwright'};
    rec.events.push({...event,status:'unhandled'});
    return {ok:true};
  }
  async dispatch(applicationId, message) {
    const rec = this.require(applicationId);
    if (rec.page.isClosed()) throw new Error('PLAYWRIGHT_PAGE_CLOSED');
    return rec.page.evaluate(msg => window.__pwRuntimeDispatch(msg), message);
  }
  async upload(applicationId, filePath, index, name, mime) {
    const rec = this.require(applicationId);
    if (!fs.existsSync(filePath)) throw new Error('UPLOAD_FILE_NOT_FOUND');
    const input = rec.page.locator("input[type=file][name='files'], input[type=file]").first();
    await input.waitFor({state:'visible',timeout:20000});
    await input.setInputFiles({name:name || path.basename(filePath),mimeType:mime || 'application/octet-stream',buffer:fs.readFileSync(filePath)});
    const result = await this.dispatch(applicationId,{type:'BDRIS_ACTION',action:'UPLOAD_FILE',index,name:name || path.basename(filePath),mime:mime || 'application/octet-stream'});
    return result;
  }
  require(id) { const rec=this.sessions.get(String(id)); if(!rec) throw new Error('APPLICATION_SESSION_NOT_FOUND'); return rec; }
  view(rec) { return {applicationId:rec.applicationId,profileId:rec.profileId,sessionId:rec.sessionId,status:rec.status,url:rec.page.url(),createdAt:rec.createdAt,lastError:rec.lastError,documentReady:rec.documentReady}; }
  list() { return [...this.sessions.values()].map(r=>this.view(r)); }
  events(id) { return this.require(id).events.slice(-100); }
  async close(id) { const rec=this.sessions.get(String(id)); if(!rec)return false; rec.closed=true; this.sessions.delete(String(id)); await rec.context.close().catch(()=>{}); return true; }
  async shutdown() { for(const id of [...this.sessions.keys()]) await this.close(id); if(this.browser) await this.browser.close().catch(()=>{}); this.browser=null; }
}
module.exports = { PlaywrightSessionManager };
