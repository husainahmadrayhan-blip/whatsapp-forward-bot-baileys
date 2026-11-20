'use strict';

const fs = require('fs');
const path = require('path');
let qrcode = null;
function loadQr() { if (!qrcode) qrcode = require('qrcode-terminal'); return qrcode; }
let BAILEYS = null;
let pino = null;
function loadPino() { if (!pino) pino = require('pino'); return pino; }
function loadBaileys() {
  if (!BAILEYS) BAILEYS = require('baileys');
  return BAILEYS;
}

function cleanJid(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.endsWith('@c.us')) return `${raw.slice(0, -5)}@s.whatsapp.net`;
  if (raw.endsWith('@s.whatsapp.net') || raw.endsWith('@g.us') || raw.endsWith('@lid')) return raw;
  if (/^\d+$/.test(raw)) return `${raw}@s.whatsapp.net`;
  return raw;
}

function serializedId(key) {
  if (!key) return '';
  return `${key.fromMe ? 'true' : 'false'}_${key.remoteJid || ''}_${key.id || ''}`;
}

function getMessageContent(message) {
  const m = message?.message || {};
  if (m.imageMessage) return m.imageMessage;
  if (m.videoMessage) return m.videoMessage;
  if (m.documentMessage) return m.documentMessage;
  if (m.audioMessage) return m.audioMessage;
  if (m.stickerMessage) return m.stickerMessage;
  return null;
}

function unwrapMessageText(message) {
  const m = message?.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m.templateButtonReplyMessage?.selectedId ||
    ''
  );
}

function mediaInfo(message) {
  const c = getMessageContent(message);
  if (!c) return null;
  const mime = String(c.mimetype || 'application/octet-stream');
  let filename = c.fileName || '';
  if (!filename) filename = mime === 'application/pdf' ? 'document.pdf' : (mime.startsWith('image/') ? 'image.jpg' : 'media.bin');
  return { mimetype: mime, filename };
}

class BaileysMessageAdapter {
  constructor(transport, raw) {
    this.transport = transport;
    this.raw = raw;
    const key = raw?.key || {};
    this.id = { _serialized: serializedId(key), id: key.id || '', remote: key.remoteJid || '', fromMe: !!key.fromMe };
    this.mediaKey = key.id || '';
    this.from = String(key.remoteJid || '').trim();
    this.fromMe = !!key.fromMe;
    this.botGenerated = !!(key.id && transport?._botOutboundIds?.has(String(key.id)));
    this.author = String(key.participant || (this.from.endsWith('@g.us') ? '' : this.from) || '').trim();
    this.senderId = this.author || this.from;
    this.customerId = this.from.endsWith('@g.us') ? this.author : this.from;
    this.groupId = this.from.endsWith('@g.us') ? this.from : '';
    this.body = String(unwrapMessageText(raw) || '');
    const reaction = raw?.message?.reactionMessage;
    this.reaction = String(reaction?.text || '');
    this.reactionTargetId = String(reaction?.key?.id || '');
    this.hasMedia = !!getMessageContent(raw);
    this.mimetype = mediaInfo(raw)?.mimetype || '';
    this._mediaFilename = mediaInfo(raw)?.filename || '';
    this._contact = null;
  }

  async downloadMedia() {
    if (!this.hasMedia) return null;
    const buffer = await this.transport.downloadMedia(this.raw);
    if (!buffer) return null;
    const info = mediaInfo(this.raw) || {};
    return {
      data: Buffer.from(buffer).toString('base64'),
      mimetype: info.mimetype || 'application/octet-stream',
      filename: info.filename || 'media.bin'
    };
  }

  async reply(content, options = {}) {
    return this.transport.sendReply(this.raw, content, options);
  }

  async getChat() {
    return this.transport.getChat(this.from);
  }

  async getContact() {
    if (this._contact) return this._contact;
    this._contact = await this.transport.getContactById(this.from);
    return this._contact;
  }

  async getQuotedMessage() {
    const ctx = this.raw?.message?.extendedTextMessage?.contextInfo ||
      this.raw?.message?.imageMessage?.contextInfo ||
      this.raw?.message?.videoMessage?.contextInfo ||
      this.raw?.message?.documentMessage?.contextInfo;
    if (!ctx?.stanzaId) return null;
    return this.transport.makeQuotedAdapter(this.raw, ctx);
  }

  get hasQuotedMsg() {
    const ctx = this.raw?.message?.extendedTextMessage?.contextInfo ||
      this.raw?.message?.imageMessage?.contextInfo ||
      this.raw?.message?.videoMessage?.contextInfo ||
      this.raw?.message?.documentMessage?.contextInfo;
    return !!ctx?.stanzaId;
  }
}

class BaileysTransport {
  constructor(config = {}) {
    this.config = config;
    this.sock = null;
    this.ev = null;
    this.user = null;
    this.contacts = new Map();
    this.lidToPhone = new Map();
    this.phoneToLid = new Map();
    this.groupCache = new Map();
    this._startPromise = null;
    this._messageHandler = null;
    this._connectionHandler = null;
    this._qrHandler = null;
    // IDs created by this bot process. Manual messages typed by the owner also have fromMe=true,
    // so fromMe alone must never be used to suppress owner commands.
    this._botOutboundIds = new Map();
  }

  onMessagesUpsert(handler) { this._messageHandler = handler; }
  onConnectionUpdate(handler) { this._connectionHandler = handler; }
  onQr(handler) { this._qrHandler = handler; }

  async start() {
    if (this._startPromise) return this._startPromise;
    this._startPromise = this._startLoop();
    return this._startPromise;
  }

  async _startLoop() {
    const authDir = path.resolve(__dirname, String(this.config.BAILEYS_AUTH_DIR || 'auth_info_baileys'));
    fs.mkdirSync(authDir, { recursive: true });
    const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, Browsers } = loadBaileys();
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    this.authState=state;

    const sock = makeWASocket({
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, {
          info() {},
          error() {},
          warn() {},
          debug() {},
          trace() {}
        })
      },
      browser: Browsers.windows('Chrome'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      // Do not download/replay WhatsApp history during bot startup.
      // History sync was causing a large stream of background work while
      // the bot was expected to react to live messages immediately.
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: jid => String(jid || '').endsWith('@broadcast') || String(jid || '').endsWith('@status'),
      logger: loadPino()({ level: 'silent' }),
      generateHighQualityLinkPreview: false,
    });

    this.sock = sock;
    this.ev = sock.ev;
    this.saveCreds = saveCreds;

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', update => this._handleConnection(update));
    sock.ev.on('messages.upsert', event => this._handleMessages(event));
    // Reattach V153 reaction handling whenever Baileys creates a new socket.
    sock.ev.on('messages.reaction', reactions => {
      const handler = global.__BDRIS_V153_REACTION_HANDLER;
      if (typeof handler === 'function') Promise.resolve(handler(reactions)).catch(e => console.error('[V294 REACTION]', e));
    });
    sock.ev.on('contacts.upsert', contacts => this._updateContacts(contacts));
    sock.ev.on('contacts.update', contacts => this._updateContacts(contacts));
    // Baileys versions that expose LID mapping emit this event. Unknown event
    // names are harmless because the event emitter simply stores the listener.
    sock.ev.on('lid-mapping.update', update => this._updateLidMapping(update));
    sock.ev.on('groups.update', groups => this._updateGroups(groups));

    return sock;
  }

  _updateContacts(list = []) {
    for (const c of list || []) {
      if (!c?.id) continue;
      const id = String(c.id);
      this.contacts.set(id, c);
      const phone = c.phoneNumber || c.notify || c.vcard?.match(/TEL[^:]*:([+\d]+)/i)?.[1] || '';
      if (id.endsWith('@lid') && phone) {
        const digits = String(phone).replace(/\D/g, '');
        if (digits) this.lidToPhone.set(id, digits);
      }
      if (c.lid && c.phoneNumber) {
        this.lidToPhone.set(String(c.lid), String(c.phoneNumber).replace(/\D/g, ''));
      }
      if (c.phoneNumber && String(c.phoneNumber).endsWith('@s.whatsapp.net')) {
        this.phoneToLid.set(String(c.phoneNumber), id);
      }
    }
  }

  _updateLidMapping(update) {
    if (!update) return;
    const items = Array.isArray(update) ? update : [update];
    for (const x of items) {
      const lid = x?.lid || x?.id || x?.lidJid;
      const phone = x?.pn || x?.phoneNumber || x?.phone || x?.jid;
      if (lid && phone) this.lidToPhone.set(String(lid), String(phone).replace(/\D/g, ''));
    }
  }

  _updateGroups(groups = []) {
    for (const g of groups || []) {
      if (g?.id) this.groupCache.set(String(g.id), g);
    }
  }

  _handleConnection(update = {}) {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      if (this._qrHandler) this._qrHandler(qr);
      else loadQr().generate(qr, { small: true });
    }
    if (connection === 'open') {
      this.user = this.sock?.user || null;
      console.log('✅ Baileys WhatsApp connection OPEN');
      if (this._connectionHandler) this._connectionHandler(update);
    } else if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const { DisconnectReason } = loadBaileys();
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      console.log(`⚠️ Baileys WhatsApp connection CLOSED → ${code || 'unknown'}${shouldReconnect ? ' (reconnect)' : ' (logged out)'}`);
      if (this._connectionHandler) this._connectionHandler(update);
      if (shouldReconnect) {
        this._startPromise = null;
        setTimeout(() => this.start().catch(e => console.log('❌ Baileys reconnect failed:', e.message)), 3000);
      }
    }
  }

  async _handleMessages(event = {}) {
    if (!event?.messages?.length || !this._messageHandler) return;

    // Baileys emits historical/replayed messages through messages.upsert while
    // the account is doing history sync (typically type=append/prepend). Those
    // messages are NOT new customer input. Processing them here can replay old
    // orders, documents, Office routing, and /make flows while history is still
    // downloading. Only `notify` is treated as a live incoming message.
    const eventType = String(event.type || 'notify').toLowerCase();
    if (eventType !== 'notify') {
      // Baileys may replay a just-sent image in an append/prepend history batch
      // while sync is active. Do not replay ordinary historical traffic, but let
      // the V153 active-session gate inspect image messages: it additionally
      // checks the image timestamp against the current command start time.
      const imageRaw = event.messages.filter(raw => {
        let content = raw?.message || {};
        for (let depth = 0; depth < 6; depth++) {
          const next = content.ephemeralMessage?.message || content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message || content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
          if (!next) break;
          content = next;
        }
        return !!content.imageMessage || /^image\//i.test(String(content.documentMessage?.mimetype || ''));
      });
      if (!imageRaw.length) {
        console.log(`⏭️ BAILEYS HISTORY MESSAGE BATCH IGNORED → type=${eventType}, count=${event.messages.length}`);
        return;
      }
      console.log(`🖼️ BAILEYS HISTORY IMAGE CANDIDATES → type=${eventType}, count=${imageRaw.length}`);
      for (const raw of imageRaw) {
        if (!raw?.key?.remoteJid) continue;
        const msg = new BaileysMessageAdapter(this, raw);
        Promise.resolve()
          .then(() => this._messageHandler(msg, 'history-image'))
          .catch(e => console.log('❌ Baileys history image handler error:', e?.message || e));
      }
      return;
    }

    // Never serialize live messages behind another long-running business
    // workflow. Each live message gets its own async task immediately.
    for (const raw of event.messages) {
      if (!raw?.key?.remoteJid) continue;
      const msg = new BaileysMessageAdapter(this, raw);
      Promise.resolve()
        .then(() => this._messageHandler(msg, 'notify'))
        .catch(e => console.log('❌ Baileys messages.upsert handler error:', e?.message || e));
    }
  }

  async downloadMedia(raw) {
    const { downloadMediaMessage } = loadBaileys();
    return downloadMediaMessage(raw, 'buffer', {}, {
      reuploadRequest: async message => {
        if (this.sock?.updateMediaMessage) return this.sock.updateMediaMessage(message);
        return message;
      }
    });
  }

  _rememberBotOutbound(result) {
    const id = String(result?.key?.id || '');
    if (!id) return result;
    const now = Date.now();
    this._botOutboundIds.set(id, now);
    const cutoff = now - 5 * 60 * 1000;
    for (const [k, t] of this._botOutboundIds) if (t < cutoff) this._botOutboundIds.delete(k);
    return result;
  }

  async sendMessage(target, content, options = {}) {
    if (!this.sock) throw new Error('Baileys socket is not connected');
    const jid = cleanJid(target);
    if (!jid) throw new Error('Invalid WhatsApp target');

    // Transport-level media contract used by the existing business logic.
    if (content && typeof content === 'object' && content.data && content.mimetype) {
      const buffer = Buffer.from(content.data, 'base64');
      const mime = String(content.mimetype);
      const caption = options?.caption ? String(options.caption) : undefined;
      let payload;
      if (mime.startsWith('image/')) {
        payload = { image: buffer, caption };
      } else if (mime.startsWith('video/')) {
        payload = { video: buffer, mimetype: mime, caption };
      } else {
        payload = { document: buffer, mimetype: mime, fileName: String(content.filename || content.fileName || 'document'), caption };
      }
      if (!payload.caption) delete payload.caption;
      return this._rememberBotOutbound(await this.sock.sendMessage(jid, payload));
    }

    if (Buffer.isBuffer(content)) {
      return this._rememberBotOutbound(await this.sock.sendMessage(jid, { document: content, fileName: String(options.fileName || 'document'), mimetype: String(options.mimetype || 'application/octet-stream'), caption: options.caption }));
    }

    return this._rememberBotOutbound(await this.sock.sendMessage(jid, { text: String(content ?? '') }));
  }

  async sendReply(raw, content, options = {}) {
    if (!this.sock) throw new Error('Baileys socket is not connected');
    const jid = cleanJid(raw?.key?.remoteJid);
    if (!jid) throw new Error('Reply target unavailable');
    let result;
    if (content && typeof content === 'object' && content.data && content.mimetype) {
      const buffer = Buffer.from(content.data, 'base64');
      const mime = String(content.mimetype);
      const payload = mime.startsWith('image/')
        ? { image: buffer, caption: options.caption || '' }
        : mime.startsWith('video/')
          ? { video: buffer, mimetype: mime, caption: options.caption || '' }
          : { document: buffer, mimetype: mime, fileName: content.filename || 'document', caption: options.caption || '' };
      result = this._rememberBotOutbound(await this.sock.sendMessage(jid, payload, { quoted: raw }));
    } else {
      result = this._rememberBotOutbound(await this.sock.sendMessage(jid, { text: String(content ?? '') }, { quoted: raw }));
    }
    return {
      id: {
        _serialized: serializedId(result?.key),
        id: result?.key?.id || '',
        remote: result?.key?.remoteJid || jid,
        fromMe: true
      },
      key: result?.key || null
    };
  }

  async getNumberId(number) {
    const digits = String(number || '').replace(/\D/g, '');
    if (!digits) return null;
    return { _serialized: `${digits}@s.whatsapp.net`, user: digits, server: 's.whatsapp.net' };
  }

  async getContactById(id) {
    const raw = String(id || '').trim();
    const c = this.contacts.get(raw);
    if(raw.endsWith('@lid') && !this.lidToPhone.get(raw) && !c?.phoneNumber){
      // Resolve only through Baileys' verified local Signal mapping. Never
      // manufacture a phone number from an opaque LID's numeric prefix.
      const mapping=this.sock?.signalRepository?.lidMapping;
      if(typeof mapping?.getPNForLID==='function'){
        try{const pn=await mapping.getPNForLID(raw);if(pn)this.lidToPhone.set(raw,String(pn).split('@')[0].replace(/:\d+$/,''));}catch(_){}
      }
    }
    if (c) return this._contactObject(raw, c);
    if (raw.endsWith('@lid')) {
      const phone = this.lidToPhone.get(raw);
      if (phone) return this._contactObject(raw, { id: raw, phoneNumber: phone });
    }
    if (raw.endsWith('@s.whatsapp.net') || raw.endsWith('@c.us')) {
      const digits = raw.split('@')[0];
      const lid = this.phoneToLid.get(`${digits}@s.whatsapp.net`);
      return this._contactObject(raw, { id: raw, phoneNumber: digits, lid });
    }
    return this._contactObject(raw, { id: raw });
  }

  _contactObject(id, c) {
    const phone = String(c?.phoneNumber || this.lidToPhone.get(id) || '').replace(/\D/g, '');
    return {
      id: { user: id.split('@')[0], _serialized: id },
      number: phone,
      phone,
      name: c?.name || c?.notify || c?.verifiedName || '',
      pushname: c?.notify || c?.name || '',
      isMyContact: !!c?.isMyContact
    };
  }

  async getChat(jid) {
    const id = String(jid || '').trim();
    if (id.endsWith('@g.us')) {
      try {
        const metadata = await this.sock.groupMetadata(id);
        this.groupCache.set(id, metadata);
        return { id: { _serialized: id }, isGroup: true, name: metadata?.subject || '' };
      } catch (_) {
        const cached = this.groupCache.get(id);
        return { id: { _serialized: id }, isGroup: true, name: cached?.subject || '' };
      }
    }
    return { id: { _serialized: id }, isGroup: false, name: '' };
  }

  makeQuotedAdapter(raw, ctx) {
    const pseudo = {
      key: {
        remoteJid: raw?.key?.remoteJid,
        id: ctx?.stanzaId || '',
        participant: ctx?.participant || raw?.key?.remoteJid || '',
        fromMe: false
      },
      message: ctx?.quotedMessage || {}
    };
    return new BaileysMessageAdapter(this, pseudo);
  }

  async getState() {
    return this.sock?.user ? 'CONNECTED' : 'DISCONNECTED';
  }
}

module.exports = { BaileysTransport, BaileysMessageAdapter, cleanJid, serializedId };
