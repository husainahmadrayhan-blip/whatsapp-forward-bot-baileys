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

function safeNormalizeJid(jid) {
  const raw = String(jid || '').trim();
  if (!raw) return '';
  try {
    const { jidNormalizedUser } = loadBaileys();
    if (typeof jidNormalizedUser === 'function') {
      const norm = jidNormalizedUser(raw);
      if (norm) return String(norm).trim();
    }
  } catch (_) {}
  return cleanJid(raw);
}

function unwrapMessageContent(message) {
  let current = (message && typeof message === 'object' && message.message && typeof message.message === 'object')
    ? message.message
    : (message || {});
  for (let depth = 0; depth < 8; depth++) {
    if (!current || typeof current !== 'object') break;
    const editedInner =
      current.editedMessage?.message?.protocolMessage?.editedMessage ||
      current.editedMessage?.message ||
      current.protocolMessage?.editedMessage ||
      null;
    const next =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.documentWithCaptionMessage?.message ||
      current.deviceSentMessage?.message ||
      editedInner ||
      null;
    if (!next || typeof next !== 'object') break;
    current = next;
  }
  return current || {};
}

function hasImageMessage(message) {
  const content = unwrapMessageContent(message);
  if (content.imageMessage) return true;
  const document = content.documentMessage;
  return !!document && /^image\//i.test(String(document.mimetype || ""));
}

function extractContextFromContainer(container) {
  if (!container || typeof container !== 'object') return null;
  const directCandidates = [
    container.extendedTextMessage?.contextInfo,
    container.imageMessage?.contextInfo,
    container.videoMessage?.contextInfo,
    container.documentMessage?.contextInfo,
    container.audioMessage?.contextInfo,
    container.stickerMessage?.contextInfo,
    container.buttonsResponseMessage?.contextInfo,
    container.listResponseMessage?.contextInfo,
    container.templateButtonReplyMessage?.contextInfo,
    container.interactiveResponseMessage?.contextInfo,
    container.messageContextInfo,
    container.contextInfo
  ];
  for (const cand of directCandidates) {
    if (cand && typeof cand === 'object' && (cand.quotedMessage || cand.stanzaId || cand.participant)) {
      return cand;
    }
  }
  for (const cand of directCandidates) {
    if (cand && typeof cand === 'object') {
      return cand;
    }
  }
  return null;
}

function getMessageContextInfo(message) {
  const unwrapped = unwrapMessageContent(message);
  const direct = extractContextFromContainer(unwrapped);
  if (direct) return direct;

  const roots = [unwrapped, message?.message, message].filter(Boolean);
  const queue = roots.map(value => ({ value, depth: 0 }));
  const seen = new Set();
  let fallback = null;
  while (queue.length) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 10) continue;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (!child || typeof child !== 'object') continue;
      if (key === 'contextInfo' || key === 'messageContextInfo') {
        if (child.quotedMessage || child.stanzaId) return child;
        if (!fallback) fallback = child;
      }
      queue.push({ value: child, depth: depth + 1 });
    }
  }
  return fallback;
}

function getMessageContent(message) {
  const m = unwrapMessageContent(message);
  if (m.imageMessage) return m.imageMessage;
  if (m.videoMessage) return m.videoMessage;
  if (m.documentMessage) return m.documentMessage;
  if (m.audioMessage) return m.audioMessage;
  if (m.stickerMessage) return m.stickerMessage;
  return null;
}

function unwrapMessageText(message) {
  // Text/captions may be nested in the same WhatsApp envelopes as media.
  const m = unwrapMessageContent(message);
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m.templateButtonReplyMessage?.selectedId ||
    m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson ||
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
    const normalizedRemote = safeNormalizeJid(key.remoteJid) || String(key.remoteJid || '').trim();
    const participantIdentity = key.participantPn || key.participantAlt || key.participant;
    const normalizedParticipant = safeNormalizeJid(participantIdentity) || String(participantIdentity || '').trim();
    this.id = { _serialized: serializedId({ ...key, remoteJid: normalizedRemote }), id: key.id || '', remote: normalizedRemote, fromMe: !!key.fromMe };
    this.mediaKey = key.id || '';
    this.from = normalizedRemote;
    this.fromMe = !!key.fromMe;
    this.botGenerated = !!(key.id && transport?._botOutboundIds?.has(String(key.id)));
    this.author = String(normalizedParticipant || (this.from.endsWith('@g.us') ? '' : this.from) || '').trim();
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
    const ctx = getMessageContextInfo(this.raw);
    const rawQuoted = ctx?.quotedMessage || null;
    const unwrappedQuoted = rawQuoted ? unwrapMessageContent({ message: rawQuoted }) : null;
    const qkeys = unwrappedQuoted && typeof unwrappedQuoted === 'object' ? Object.keys(unwrappedQuoted) : [];
    const qimage =
      unwrappedQuoted?.imageMessage ||
      (unwrappedQuoted?.documentMessage && /^image\//i.test(String(unwrappedQuoted.documentMessage.mimetype || '')) ? unwrappedQuoted.documentMessage : null) ||
      null;
    const normRemote = safeNormalizeJid(this.raw?.key?.remoteJid || this.from);
    const normParticipant = safeNormalizeJid(ctx?.participant || this.raw?.key?.participant || '');
    console.log('[BAILEYS QUOTED RAW RESULT]', JSON.stringify({
      commandId: this.raw?.key?.id || '',
      remoteJid: normRemote,
      participant: normParticipant,
      contextFound: !!ctx,
      contextKeys: ctx ? Object.keys(ctx) : [],
      quotedFound: !!unwrappedQuoted,
      quotedKeys: qkeys,
      imageMime: qimage?.mimetype || '',
      imageUrl: !!qimage?.url,
      mediaKey: !!qimage?.mediaKey,
      stanzaId: ctx?.stanzaId || ''
    }));
    if (!unwrappedQuoted) return null;
    const adapter = this.transport.makeQuotedAdapter(this.raw, {
      ...ctx,
      participant: normParticipant,
      quotedMessage: unwrappedQuoted
    });
    console.log('[BAILEYS QUOTED ADAPTER RESULT]', JSON.stringify({
      remoteJid: adapter.from,
      senderId: adapter.senderId,
      hasMedia: adapter.hasMedia,
      mimetype: adapter.mimetype,
      body: adapter.body.slice(0, 80),
      filename: adapter._mediaFilename
    }));
    return adapter;
  }

  get hasQuotedMsg() {
    const ctx = getMessageContextInfo(this.raw);
    const rawQuoted = ctx?.quotedMessage || null;
    const unwrappedQuoted = rawQuoted ? unwrapMessageContent({ message: rawQuoted }) : null;
    const hasQuote = !!(unwrappedQuoted && typeof unwrappedQuoted === 'object' && Object.keys(unwrappedQuoted).length > 0);
    if (!hasQuote && String(this.body || '').trim().startsWith('/make')) {
      const unwrappedRoot = unwrapMessageContent(this.raw);
      const activeCtx = ctx || extractContextFromContainer(unwrappedRoot) || {};
      const normRemote = safeNormalizeJid(this.raw?.key?.remoteJid || this.from);
      const normParticipant = safeNormalizeJid(activeCtx?.participant || this.raw?.key?.participant || '');
      console.log('[BAILEYS QUOTE DIAG] no quote context; remoteJid=' + normRemote +
        ' participant=' + (normParticipant || 'none') +
        ' stanzaId=' + (activeCtx?.stanzaId || 'none') +
        ' rawKeys=' + Object.keys(this.raw?.message || {}).join(',') +
        ' unwrappedKeys=' + Object.keys(unwrappedRoot || {}).join(',') +
        ' contextKeys=' + Object.keys(activeCtx || {}).join(','));
    }
    return hasQuote;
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
    const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, fetchLatestWaWebVersion, fetchLatestBaileysVersion, Browsers } = loadBaileys();
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    this.authState=state;
    let version;
    try {
      const latest = await (typeof fetchLatestWaWebVersion === 'function' ? fetchLatestWaWebVersion() : fetchLatestBaileysVersion());
      if (Array.isArray(latest?.version)) version = latest.version;
    } catch (_) {}

    const sock = makeWASocket({
      ...(version ? { version } : {}),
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

    const eventType = String(event.type || 'notify').toLowerCase();
    if (eventType !== 'notify') {
      // History batches must never replay text, commands, orders, or arbitrary
      // media. Only image messages are forwarded as candidates; the main router
      // and V153 then require a currently active office session and a timestamp
      // newer than that session's command before registering the image.
      if (!['append', 'prepend'].includes(eventType)) {
        console.log(`⏭️ BAILEYS HISTORY MESSAGE BATCH IGNORED → type=${eventType}, count=${event.messages.length}`);
        return;
      }
      const imageCandidates = event.messages.filter(raw =>
        raw?.key?.remoteJid && hasImageMessage(raw)
      );
      if (!imageCandidates.length) {
        console.log(`⏭️ BAILEYS HISTORY MESSAGE BATCH IGNORED → type=${eventType}, count=${event.messages.length}`);
        return;
      }
      console.log(`🖼️ BAILEYS HISTORY IMAGE CANDIDATES → type=${eventType}, count=${imageCandidates.length}`);
      for (const raw of imageCandidates) {
        const historyContent = unwrapMessageContent(raw);
        console.log('[BAILEYS HISTORY IMAGE DIAG]', JSON.stringify({ id: raw?.key?.id || '', fromMe: !!raw?.key?.fromMe, keys: Object.keys(historyContent || {}), caption: String(historyContent?.imageMessage?.caption || historyContent?.documentMessage?.caption || '').slice(0, 80), timestamp: raw?.messageTimestamp || null }));
        // Internal marker consumed by shouldOwnRawMessage; it is not sent to WhatsApp.
        raw.__v153HistoryImage = true;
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
      if (hasImageMessage(raw)) {
        const msgId = String(raw?.key?.id || '');
        const isBotOutbound = raw?.key?.fromMe === true && msgId && this._botOutboundIds?.has(msgId);
        const registryHandler = global.__BDRIS_V153_IMAGE_REGISTRY_HANDLER;
        if (!isBotOutbound && typeof registryHandler === 'function') {
          Promise.resolve()
            .then(() => registryHandler({ messages: [raw], type: eventType }))
            .catch(e => console.log('❌ V153 live image registry forward error:', e?.message || e));
        }
      }
      if (msg.hasMedia || /^(?:\/make|\/mak|\/মেইক|\/verified)\s*$/iu.test(msg.body.trim())) {
        const liveContent = unwrapMessageContent(raw);
        console.log('[BAILEYS LIVE MESSAGE DIAG]', JSON.stringify({ id: raw?.key?.id || '', fromMe: !!raw?.key?.fromMe, body: msg.body.slice(0, 80), hasMedia: msg.hasMedia, mimetype: msg.mimetype || '', keys: Object.keys(liveContent || {}), quoted: msg.hasQuotedMsg, timestamp: raw?.messageTimestamp || null }));
      }
      Promise.resolve()
        .then(() => this._messageHandler(msg, 'notify'))
        .catch(e => console.log('❌ Baileys messages.upsert handler error:', e?.message || e));
    }
  }

  async downloadMedia(raw) {
    const { downloadMediaMessage } = loadBaileys();
    const content = unwrapMessageContent(raw);
    const media = content.imageMessage || content.videoMessage || content.documentMessage || content.audioMessage || null;
    const started = Date.now();
    console.log('[BAILEYS MEDIA DOWNLOAD START]', JSON.stringify({ id:raw?.key?.id || '', remoteJid:raw?.key?.remoteJid || '', messageKeys:Object.keys(content || {}), mimetype:media?.mimetype || '', urlPresent:!!media?.url, directPathPresent:!!media?.directPath, mediaKeyPresent:!!media?.mediaKey, fileLength:media?.fileLength || null }));
    try {
      const result = await downloadMediaMessage(raw, 'buffer', {}, {
        reuploadRequest: async message => {
          console.log('[BAILEYS MEDIA REUPLOAD REQUEST]', JSON.stringify({ id:message?.key?.id || '', hasUpdateMediaMessage:typeof this.sock?.updateMediaMessage === 'function' }));
          if (this.sock?.updateMediaMessage) return this.sock.updateMediaMessage(message);
          return message;
        }
      });
      const buffer = Buffer.isBuffer(result) ? result : Buffer.from(result || []);
      console.log('[BAILEYS MEDIA DOWNLOAD RESULT]', JSON.stringify({ id:raw?.key?.id || '', ok:buffer.length>0, bytes:buffer.length, elapsedMs:Date.now()-started, sha256:require('crypto').createHash('sha256').update(buffer).digest('hex') }));
      return buffer;
    } catch (error) {
      console.log('[BAILEYS MEDIA DOWNLOAD ERROR]', JSON.stringify({ id:raw?.key?.id || '', elapsedMs:Date.now()-started, name:error?.name || '', message:error?.message || String(error), statusCode:error?.output?.statusCode || error?.statusCode || null, data:error?.data || null }));
      throw error;
    }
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

    if (content && typeof content === 'object' && Buffer.isBuffer(content.document)) {
      const mime = String(content.mimetype || options?.mimetype || 'application/pdf');
      const fileName = String(content.fileName || content.filename || options?.fileName || 'document.pdf');
      const caption = content.caption || options?.caption || undefined;
      const payload = { document: content.document, mimetype: mime, fileName };
      if (caption) payload.caption = String(caption);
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
    const remoteJid = safeNormalizeJid(raw?.key?.remoteJid || '');
    const rawParticipant = safeNormalizeJid(ctx?.participant || raw?.key?.participant || '');
    let participant = rawParticipant;
    if (participant.endsWith('@lid')) {
      const mappedPhone = this.lidToPhone?.get(participant) || this.contacts?.get(participant)?.phoneNumber || '';
      const digits = String(mappedPhone).replace(/\D/g, '');
      if (digits) {
        this.lidToPhone?.set(participant, digits);
        this.phoneToLid?.set(digits + '@s.whatsapp.net', participant);
      }
    }
    const unwrappedQuoted = unwrapMessageContent({ message: ctx?.quotedMessage || {} });
    const pseudo = {
      key: {
        remoteJid,
        id: ctx?.stanzaId || '',
        participant: participant || remoteJid,
        fromMe: false
      },
      message: unwrappedQuoted
    };
    return new BaileysMessageAdapter(this, pseudo);
  }
  async getState() {
    return this.sock?.user ? 'CONNECTED' : 'DISCONNECTED';
  }
}

module.exports = { BaileysTransport, BaileysMessageAdapter, cleanJid, serializedId };

