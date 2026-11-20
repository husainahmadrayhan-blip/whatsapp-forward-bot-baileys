const fs = require('fs');
const path = require('path');

function clean(v) { return String(v ?? '').replace(/\r/g, '').trim(); }
function norm(v) { return clean(v).toLowerCase().replace(/[‐‑‒–—]/g, '-').replace(/\s+/g, ' ').trim(); }
function digits(v) { return String(v || '').replace(/[^0-9]/g, ''); }
function jid(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return raw;
  const d = digits(raw);
  return d ? `${d}@c.us` : '';
}

const SERVICES = {
  SAIN: { name: 'Sai অর্ডার', base: null, destinationKey: 'SAIN' },
  BIOMETRIC: { name: 'Nid অর্ডার', base: 100, destinationKey: 'BIOMETRIC' },
  BIO_SIGN_SERVER: { name: 'Biometric + Sign / Server', base: 150, destinationKey: 'BIOMETRIC' },
  CDR_3M: { name: 'CDR 3M', base: 650, restricted: true },
  CDR_6M: { name: 'CDR 6M', base: 850, restricted: true },
  LOCATION: { name: 'Location', base: 250, restricted: true },
  USER_PASS: { name: 'User Pass', base: 70, destinationKey: 'USER_PASS' },
  BIKASH_INFO: { name: 'বিকাশ Info', base: 900, destinationKey: 'BIKASH_INFO' },
  REGISTRATION_DATA: { name: 'নিবন্ধন Data', base: null, request: true },
  SMART_CARD: { name: 'Smart Card', base: 100, destinationKey: 'SMART_CARD' },
  SERVER_COPY: { name: 'Server Copy', base: 40, destinationKey: 'SERVER_COPY' },
  BENEFIT_DOWNLOAD: { name: 'ভাতা Download', base: 40, destinationKey: 'BENEFIT_DOWNLOAD' },
  IMEI: { name: 'IMEI Service', base: 650, restricted: true }
};

const ALIASES = {
  SAIN: ['sain','sign','signature','সাইন','সই','সিগনেচার'],
  BIOMETRIC: ['nid','nid order','nid অর্ডার','এনআইডি','এনআইডি অর্ডার','জাতীয় পরিচয়পত্র','জাতীয় পরিচয়পত্র','biometric','biometic','বায়োমেট্রিক','বায়োমেট্রিক'],
  BIO_SIGN_SERVER: ['bio+sign','bio sign','biometric sign server','বায়ো+সাইন','বায়ো সাইন','বায়োমেট্রিক + সাইন','বায়োমেট্রিক সাইন server'],
  CDR_3M: ['cdr 3m','cdr 3 month','cdr ৩m','cdr ৩ মাস'],
  CDR_6M: ['cdr 6m','cdr 6 month','cdr ৬m','cdr ৬ মাস'],
  LOCATION: ['location','লোকেশন','লোকেশন লাগবে'],
  USER_PASS: ['user pass','user pas','userpass','ইউজার পাস','ইউজার পাশ'],
  BIKASH_INFO: ['বিকাশ info','বিকাশ ইনফো','bkash info','bikash info'],
  REGISTRATION_DATA: ['নিবন্ধন data','নিবন্ধন ডাটা','নিবন্ধন ডেটা','registration data','registration ডাটা'],
  SMART_CARD: ['smart card','স্মার্ট কার্ড'],
  SERVER_COPY: ['server copy','সার্ভার কপি'],
  BENEFIT_DOWNLOAD: ['ভাতা download','ভাতা ডাউনলোড','ভাতা ডাওনলোড','benefit download'],
  IMEI: ['imei','আইমিইআই','আইমি']
};

class OrderSystem {
  constructor(config, client) {
    this.config = config;
    this.client = client;
    this.orders = new Map();
    this.sessions = new Map();
    this.counter = 0;
    this.dbFile = path.resolve(__dirname, config.ORDER_DB_FILE || 'orders.json');
    this.load();
  }

  serviceCatalog() {
    const custom = this.config.ORDER_SERVICES;
    if (Array.isArray(custom) && custom.length) {
      const out = {};
      for (const item of custom) {
        const key = String(item?.key || '').trim().toUpperCase();
        if (!key || item?.enabled === false) continue;
        out[key] = {
          name: String(item?.name || key),
          base: item?.rate === '' || item?.rate == null ? null : Number(item.rate),
          destinationKey: String(item?.destinationKey || key),
          restricted: item?.restricted === true,
          request: item?.request === true,
          aliases: Array.isArray(item?.aliases) ? item.aliases : []
        };
      }
      if (Object.keys(out).length) return out;
    }
    return SERVICES;
  }

  serviceKeys() { return Object.keys(this.serviceCatalog()); }
  serviceByKey(key) { return this.serviceCatalog()[key]; }

  enabled() { return this.config.ORDER_SYSTEM_ENABLED !== false; }

  admins() {
    const a = Array.isArray(this.config.ORDER_ADMIN_NUMBERS) ? this.config.ORDER_ADMIN_NUMBERS : [];
    const fallback = this.config.OFFICE_MATCH_ADMIN_NUMBER ? [this.config.OFFICE_MATCH_ADMIN_NUMBER] : [];
    return [...new Set([...a, ...fallback].map(jid).filter(Boolean))];
  }

  isAdmin(message) {
    const from = String(message?.from || '');
    const author = String(message?.author || '');
    return this.admins().includes(from) || this.admins().includes(author);
  }

  customerId(message) {
    const from = String(message?.from || '');
    return from.endsWith('@g.us') ? String(message?.author || from) : from;
  }

  save() {
    try {
      fs.writeFileSync(this.dbFile, JSON.stringify({ counter: this.counter, orders: [...this.orders.values()] }, null, 2), 'utf8');
    } catch (e) { console.log('⚠️ Order DB save:', e.message); }
  }

  load() {
    try {
      if (!fs.existsSync(this.dbFile)) return;
      const data = JSON.parse(fs.readFileSync(this.dbFile, 'utf8'));
      this.counter = Number(data.counter || 0);
      for (const o of (data.orders || [])) this.orders.set(o.id, o);
    } catch (e) { console.log('⚠️ Order DB load:', e.message); }
  }

  newId() { this.counter += 1; return `ORD-${String(this.counter).padStart(6, '0')}`; }

  destination(serviceKey) {
    const service = this.serviceByKey(serviceKey);
    const key = service?.destinationKey;
    const number = key ? this.config.ORDER_DESTINATIONS?.[key] : '';
    return number ? jid(number) : '';
  }

  menu() {
    const services = this.serviceCatalog();
    const lines = ['🛒 *Order System*', '', 'অর্ডার করতে নিচের নম্বর পাঠান:', ''];
    Object.entries(services).forEach(([key, s], i) => {
      const rate = s.base == null ? 'Admin rate' : `৳${s.base}`;
      lines.push(`${i + 1}️⃣ ${s.name} — ${rate}${s.restricted ? ' (manual review)' : ''}`);
    });
    lines.push('', 'অথবা লিখুন: /order <service>', 'যেমন: /order cdr 3m');
    return lines.join('\n');
  }

  findService(text) {
    const raw = norm(text);
    const hasExplicitOrderPrefix = /^(?:\/order\b|order\s*)/i.test(raw);
    const t = raw.replace(/^\/order\s*/i, '').replace(/^order\s*/i, '').trim();
    const catalog = this.serviceCatalog();
    const map = Object.keys(catalog);
    if (hasExplicitOrderPrefix) {
      const n = t.match(/^(\d{1,2})[\s.)-]*$/);
      if (n && map[Number(n[1]) - 1]) return map[Number(n[1]) - 1];
    }
    for (const [key, service] of Object.entries(catalog)) {
      const aliases = [...(ALIASES[key] || []), ...(service.aliases || []), service.name, key];
      if (aliases.some(a => t === norm(a))) return key;
    }
    return null;
  }

  async sendToRecipient(number, text, media) {
    const target = jid(number);
    if (!target) return false;
    try {
      if (media) await this.client.sendMessage(target, media, { caption: text });
      else await this.client.sendMessage(target, text);
      return true;
    } catch (e) {
      console.log(`❌ Order send → ${target}:`, e.message);
      return false;
    }
  }

  async sendOrderRequest(order, extra = '') {
    const destination = this.destination(order.serviceKey);
    const adminText = [
      `🛒 ORDER REQUEST`,
      `Order: ${order.id}`,
      `Service: ${order.service}`,
      `Customer: ${order.customerId}`,
      `Customer Rate: ${order.customerRate == null ? 'Admin rate' : `৳${order.customerRate}`}`,
      extra,
      '',
      'এই Order-এর উত্তর/Status শুধুমাত্র এই মেসেজে Reply করে দিন।'
    ].filter(Boolean).join('\n');

    if (destination) {
      const sent = await this.sendToRecipient(destination, adminText);
      if (sent) {
        order.destination = destination;
        order.officeMessageId = null;
        order.status = 'Pending';
        order.updatedAt = Date.now();
        this.save();
      }
      return sent;
    }

    const admins = this.admins();
    if (!admins.length) return false;
    let ok = false;
    for (const admin of admins) ok = (await this.sendToRecipient(admin, adminText)) || ok;
    if (ok) { order.status = 'Pending'; order.updatedAt = Date.now(); this.save(); }
    return ok;
  }

  async startOrder(message, serviceKey) {
    const service = this.serviceByKey(serviceKey);
    if (!service) return false;
    const customer = this.customerId(message);
    const order = {
      id: this.newId(), customerId: customer, serviceKey, service: service.name,
      baseRate: service.base, customerRate: service.base == null ? null : service.base,
      status: 'Created', createdAt: Date.now(), updatedAt: Date.now()
    };
    this.orders.set(order.id, order);
    this.save();

    if (service.restricted) {
      order.status = 'ManualReview';
      order.updatedAt = Date.now();
      this.save();
      await message.reply(`⚠️ ${service.name} automated sensitive-data order flow-এ করা হবে না।\nOrder: ${order.id}`);
      return true;
    }

    if (serviceKey === 'REGISTRATION_DATA') {
      this.sessions.set(customer, { type: 'registration', orderId: order.id, step: 'bnName' });
      await message.reply(`📋 নিবন্ধন Data Request\nOrder ID: ${order.id}\n\nনাম বাংলা লিখুন:`);
      return true;
    }

    if (service.base == null) {
      this.sessions.set(customer, { type: 'quote', orderId: order.id });
      const admins = this.admins();
      const target = this.destination(serviceKey);
      const receiver = target || admins[0];
      const requestText = `💰 RATE REQUEST\nOrder: ${order.id}\nService: ${service.name}\nCustomer: ${customer}\n\nএই মেসেজে Reply করে শুধু Admin Rate লিখুন।`;
      if (!receiver) {
        await message.reply(`⚠️ Rate নেওয়ার জন্য Order destination configure করা হয়নি।\nOrder: ${order.id}`);
        return true;
      }
      const sent = await this.sendToRecipient(receiver, requestText);
      if (!sent) {
        await message.reply(`⚠️ Rate request পাঠানো যায়নি।\nOrder: ${order.id}`);
        return true;
      }
      order.status = 'WaitingRate';
      order.destination = receiver;
      this.save();
      await message.reply(`📦 Order ${order.id}\nসার্ভিস: ${service.name}\n\nRate পাওয়া গেলে কনফার্ম করতে বলা হবে।`);
      return true;
    }

    order.customerRate = service.base;
    this.sessions.set(customer, { type: 'confirm', orderId: order.id, step: 'confirm' });
    await message.reply(`📦 *${service.name}*\nOrder: ${order.id}\nRate: ৳${order.customerRate}\n\n✅ অর্ডারটি কনফার্ম করতে এই মেসেজের Reply-তে *CONFIRM* লিখুন।`);
    return true;
  }

  async confirmFixedOrder(message, session) {
    const order = this.orders.get(session.orderId);
    if (!order) return false;
    const text = norm(message.body);
    if (!/^(confirm|কনফার্ম|কনফার্ম করুন)$/.test(text)) {
      await message.reply('⚠️ অর্ডার কনফার্ম করতে এই মেসেজের Reply-তে *CONFIRM* লিখুন।');
      return true;
    }
    const sent = await this.sendOrderRequest(order);
    if (!sent) {
      await message.reply('⚠️ Order destination পাওয়া যায়নি বা মেসেজ পাঠানো যায়নি।');
      return true;
    }
    order.status = 'Pending';
    order.updatedAt = Date.now();
    this.save();
    this.sessions.delete(order.customerId);
    await message.reply(`✅ Order ${order.id} কনফার্ম হয়েছে।\nRate: ৳${order.customerRate}\nঅফিস/দায়িত্বপ্রাপ্ত স্থানে পাঠানো হয়েছে।\n
এর পরের কোনো উত্তর দিতে হলে সংশ্লিষ্ট message-এ Reply করুন।`);
    return true;
  }

  async handleQuote(message, session) {
    const order = this.orders.get(session.orderId);
    if (!order) return false;
    const text = clean(message.body);
    const rate = Number(digits(text));
    if (!Number.isFinite(rate) || rate <= 0) {
      await message.reply('⚠️ এই message-এ Reply করে শুধু numeric Rate দিন।');
      return true;
    }
    order.baseRate = rate;
    order.customerRate = rate;
    order.status = 'Quoted';
    order.updatedAt = Date.now();
    this.save();
    this.sessions.set(order.customerId, { type: 'confirm', orderId: order.id, step: 'confirm' });
    await this.client.sendMessage(order.customerId, `💰 Rate পাওয়া গেছে\nOrder: ${order.id}\nRate: ৳${order.customerRate}\n\n✅ কনফার্ম করতে এই message-এর Reply-তে *CONFIRM* লিখুন।`);
    return true;
  }

  async handleRegistration(message, session) {
    const o = this.orders.get(session.orderId);
    if (!o) return false;
    const text = clean(message.body);
    if (session.step === 'bnName') { o.nameBn = text; session.step = 'enName'; await message.reply('নাম ইংরেজি লিখুন:'); return true; }
    if (session.step === 'enName') { o.nameEn = text; session.step = 'fromYear'; await message.reply('কত সাল থেকে?'); return true; }
    if (session.step === 'fromYear') { o.fromYear = text; session.step = 'toYear'; await message.reply('কত সাল পর্যন্ত?'); return true; }
    if (session.step === 'toYear') {
      o.toYear = text;
      const sent = await this.sendOrderRequest(o, `নাম বাংলা: ${o.nameBn}\nনাম ইংরেজি: ${o.nameEn}\nসময়কাল: ${o.fromYear} → ${o.toYear}`);
      o.status = sent ? 'Pending' : 'SendFailed';
      o.updatedAt = Date.now();
      this.save();
      this.sessions.delete(o.customerId);
      await message.reply(sent ? `✅ Request ${o.id} জমা হয়েছে।` : `⚠️ Request ${o.id} পাঠানো যায়নি।`);
      return true;
    }
    return false;
  }

  async handleAdmin(message) {
    if (!this.isAdmin(message)) return false;
    if (!message.hasQuotedMsg) return false;
    const quotedId = await this.quotedId(message);
    if (!quotedId) return false;

    const candidate = [...this.orders.values()].reverse().find(o => o.adminMessageId === quotedId || o.officeMessageId === quotedId || o.rateMessageId === quotedId);
    if (!candidate) return false;

    const body = clean(message.body);
    if (candidate.status === 'WaitingRate' || candidate.status === 'Created') {
      const rate = Number(digits(body));
      if (Number.isFinite(rate) && rate > 0) {
        candidate.baseRate = rate;
        candidate.customerRate = rate;
        candidate.status = 'Quoted';
        candidate.updatedAt = Date.now();
        this.save();
        await this.client.sendMessage(candidate.customerId, `💰 Rate পাওয়া গেছে\nOrder: ${candidate.id}\nAdmin Rate: ৳${rate}\nCustomer Rate: ৳${candidate.customerRate} (+৳15)\n\n✅ কনফার্ম করতে এই message-এর Reply-তে *CONFIRM* লিখুন।`);
        this.sessions.set(candidate.customerId, { type: 'confirm', orderId: candidate.id });
        return true;
      }
    }

    const status = body.match(/^(pending|processing|completed|delivered|cancelled|canceled)$/i);
    if (status) candidate.status = status[1].toLowerCase() === 'canceled' ? 'Cancelled' : status[1][0].toUpperCase() + status[1].slice(1).toLowerCase();
    else candidate.statusMessage = body;
    candidate.updatedAt = Date.now();
    this.save();
    await this.client.sendMessage(candidate.customerId, `📦 Order ${candidate.id}\n${body}\nStatus: ${candidate.status}`);
    return true;
  }

  async handle(message) {
    if (!this.enabled() || message.fromMe) return false;
    if (this.isAdmin(message)) return this.handleAdmin(message);
    const customer = this.customerId(message);
    const text = clean(message.body);

    const session = this.sessions.get(customer);
    if (session) {
      if (session.type === 'quote') return this.forwardReplyOnlyToDestination(message, session);
      if (session.type === 'registration') return this.handleRegistration(message, session);
      if (session.type === 'confirm') return this.confirmFixedOrder(message, session);
    }

    if (/^\/?orders?\s*$/i.test(text) || /^order system$/i.test(text) || /^🛒\s*order/i.test(text)) {
      await message.reply(this.menu());
      return true;
    }
    if (/^\/myorders?\s*$/i.test(text)) {
      const list = [...this.orders.values()].filter(o => o.customerId === customer).slice(-10).reverse();
      await message.reply(list.length ? list.map(o => `📦 ${o.id}\n${o.service}\nRate: ৳${o.customerRate ?? 'Admin rate'}\nStatus: ${o.status}`).join('\n\n') : 'কোনো Order পাওয়া যায়নি।');
      return true;
    }
    if (/^\/?order\s*(?:1[0-3]|[1-9])\s*$/i.test(text)) {
      const m = text.match(/^\/?order\s*(1[0-3]|[1-9])\s*$/i);
      const n = Number(m[1]);
      const service = this.serviceKeys()[n - 1];
      if (!service) { await message.reply(this.menu()); return true; }
      return this.startOrder(message, service);
    }
    if (/^\/order\b/i.test(text)) {
      const service = this.findService(text);
      if (!service) { await message.reply(this.menu()); return true; }
      return this.startOrder(message, service);
    }
    // Bare numeric messages are NEVER order commands. A customer may send
    // 1/2/3 as ordinary text, application data, or document-related text.
    // Service numbers require an explicit Order mention such as `Order 1` or
    // `/order 1`.
    return false;
  }

  async forwardReplyOnlyToDestination(message, session) {
    const o = this.orders.get(session.orderId);
    if (!o) return false;
    if (!message.hasQuotedMsg) {
      await message.reply('⚠️ এই Order-এর পরবর্তী তথ্য শুধু আগের Order message-এ Reply করে দিন।');
      return true;
    }
    const destination = o.destination || this.destination(o.serviceKey) || this.admins()[0];
    if (!destination) {
      await message.reply('⚠️ Order destination configure করা নেই।');
      return true;
    }
    let body = `💬 ORDER REPLY\nOrder: ${o.id}\nCustomer: ${o.customerId}\n\n${clean(message.body)}`;
    let media = null;
    try { if (message.hasMedia) media = await message.downloadMedia(); } catch (e) { console.log('⚠️ Order reply media:', e.message); }
    const sent = await this.sendToRecipient(destination, body, media);
    if (sent) {
      o.status = 'CustomerReplySent';
      o.updatedAt = Date.now();
      this.save();
      this.sessions.delete(o.customerId);
      await message.reply(`✅ Order ${o.id}-এর Reply পাঠানো হয়েছে।`);
    } else {
      await message.reply(`⚠️ Order ${o.id}-এর Reply পাঠানো যায়নি।`);
    }
    return true;
  }

  async quotedId(message) {
    try { const q = await message.getQuotedMessage(); return q?.id?._serialized || null; } catch { return null; }
  }
}

module.exports = { OrderSystem, SERVICES };
