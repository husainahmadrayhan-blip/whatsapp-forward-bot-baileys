const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: false });

const DEFAULT_BASE_URL = 'http://127.0.0.1:3400';
let otpTimer = null;
let otpPollInFlight = false;

function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00880')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) digits = '88' + digits;
  else if (digits.length === 10 && digits.startsWith('1')) digits = '880' + digits;
  if (!/^8801[3-9]\d{8}$/.test(digits)) return '';
  return '+' + digits;
}

function phoneFromMessage(message, transport) {
  const key = message?.raw?.key || message?.key || {};
  const context = message?.raw?.message?.extendedTextMessage?.contextInfo ||
    message?.raw?.message?.imageMessage?.contextInfo ||
    message?.raw?.message?.documentMessage?.contextInfo || {};
  const isGroup = String(key.remoteJid || message?.from || '').endsWith('@g.us');
  // A manually typed command from the connected bot account (fromMe) belongs
  // to the account logged into this socket, not the remote chat recipient.
  const ownJid = message?.fromMe ? (transport?.sock?.user?.id || transport?.sock?.user?.jid || transport?.user?.id || '') : '';
  if (ownJid) {
    const ownRaw = String(ownJid).trim();
    if (ownRaw.endsWith('@lid')) {
      const mapped = normalizePhone(transport?.lidToPhone?.get(ownRaw));
      if (mapped) return mapped;
    } else {
      const ownPhone = normalizePhone(ownRaw.split('@')[0].split(':')[0]);
      if (ownPhone) return ownPhone;
    }
  }
  // A group JID is never an account identity: resolve the actual sender PN,
  // alternate JID, participant, or a known LID->phone mapping.
  const candidates = isGroup
    ? [key.participantPn, key.participantAlt, key.participant,
       message?.senderId, message?.customerId, message?.author,
       context.participantPn, context.participantAlt, context.participant]
    : [key.remoteJidAlt, key.participantPn, key.participantAlt, key.participant,
       message?.senderId, message?.customerId, message?.sender, message?.author,
       message?.from, key.remoteJid];
  for (const item of candidates) {
    const raw = String(item || '').trim();
    if (!raw || raw.endsWith('@g.us') || raw.endsWith('@broadcast')) continue;
    if (raw.endsWith('@lid')) {
      const mapped = transport?.lidToPhone?.get(raw);
      const mappedPhone = normalizePhone(mapped);
      if (mappedPhone) return mappedPhone;
      continue;
    }
    const phone = normalizePhone(raw.split('@')[0].split(':')[0]);
    if (phone) return phone;
  }
  return '';
}

function platformConfig(options = {}) {
  return {
    baseUrl: String(options.baseUrl || process.env.UNIFIED_PLATFORM_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    key: String(options.key || process.env.UNIFIED_PLATFORM_KEY || ''),
    fetchImpl: options.fetchImpl || global.fetch
  };
}

async function resolveUser(phone, options = {}) {
  const cfg = platformConfig(options);
  if (!cfg.key || typeof cfg.fetchImpl !== 'function') return { registered: false, unavailable: true };
  const response = await cfg.fetchImpl(cfg.baseUrl + '/api/internal/bot/resolve-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Platform-Key': cfg.key },
    body: JSON.stringify({ phone }),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error('Unified Platform user lookup failed: HTTP ' + response.status);
  return response.json();
}

async function resolveMessageIdentity(message, transport, options = {}) {
  let phone = phoneFromMessage(message, transport);
  // Baileys may expose only an opaque LID. Ask its verified Signal LID map
  // before declaring the sender unknown; never derive a phone from LID digits.
  if (!phone && typeof transport?.getContactById === 'function') {
    const key = message?.raw?.key || message?.key || {};
    const context = message?.raw?.message?.extendedTextMessage?.contextInfo || {};
    const candidates = [key.participantPn,key.participantAlt,key.participant,key.remoteJidAlt,
      message?.senderId,message?.author,context.participantPn,context.participantAlt,context.participant,
      message?.from,key.remoteJid].filter(v => String(v||'').endsWith('@lid'));
    for (const lid of candidates) {
      try {
        const contact = await transport.getContactById(String(lid));
        phone = normalizePhone(contact?.phone || contact?.number || contact?.phoneNumber || '');
        if (phone) break;
      } catch (_) {}
    }
  }
  if (!phone) return null;
  const result = await resolveUser(phone, options);
  const user = result.user || null;
  return { phone, userId: user?.id == null ? null : Number(user.id), role: user?.role || '',
    registered: !!result.registered, user, unavailable: !!result.unavailable };
}

function startOtpDelivery(transport, options = {}) {
  if (otpTimer) return () => stopOtpDelivery();
  const cfg = platformConfig(options);
  if (!cfg.key || typeof cfg.fetchImpl !== 'function') {
    console.warn('[UNIFIED PLATFORM] OTP adapter disabled: platform URL/key not configured');
    return () => {};
  }

  const poll = async () => {
    if (otpPollInFlight || !transport?.sock) return;
    otpPollInFlight = true;
    try {
      const response = await cfg.fetchImpl(cfg.baseUrl + '/api/internal/otp/queue', {
        headers: { 'X-Platform-Key': cfg.key },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error('OTP queue HTTP ' + response.status);
      const payload = await response.json();
      for (const item of payload.items || []) {
        if (!item?.id || !item?.phone || !/^\d{6}$/.test(String(item.code || ''))) continue;
        if (Number(item.expires_at || 0) * 1000 <= Date.now()) continue;
        const digits = String(item.phone).replace(/\D/g, '');
        if (!/^8801[3-9]\d{8}$/.test(digits)) continue;
        const jid = digits + '@s.whatsapp.net';
        await transport.sendMessage(jid,
          'Unified Platform verification code: ' + item.code +
          '\nএই OTP ৫ মিনিটের মধ্যে ব্যবহার করুন। কাউকে কোডটি দেবেন না।');
        const marked = await cfg.fetchImpl(cfg.baseUrl + '/api/internal/bot/otp-sent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Platform-Key': cfg.key },
          body: JSON.stringify({ id: item.id }),
          signal: AbortSignal.timeout(5000)
        });
        if (!marked.ok) throw new Error('OTP sent status update failed: HTTP ' + marked.status);
        console.log('[UNIFIED PLATFORM] WhatsApp OTP delivered');
      }
    } catch (error) {
      console.warn('[UNIFIED PLATFORM] OTP delivery check failed:', error?.message || String(error));
    } finally {
      otpPollInFlight = false;
    }
  };

  poll();
  otpTimer = setInterval(poll, Number(options.intervalMs || 5000));
  if (typeof otpTimer.unref === 'function') otpTimer.unref();
  console.log('[UNIFIED PLATFORM] WhatsApp OTP delivery adapter started');
  return () => stopOtpDelivery();
}

function stopOtpDelivery() {
  if (otpTimer) clearInterval(otpTimer);
  otpTimer = null;
}

module.exports = {
  normalizePhone,
  phoneFromMessage,
  resolveUser,
  resolveMessageIdentity,
  startOtpDelivery,
  stopOtpDelivery
};

async function walletRequest(path, payload, options = {}) {
  const cfg = platformConfig(options);
  if (!cfg.key || typeof cfg.fetchImpl !== 'function') throw new Error('Unified Platform wallet is unavailable');
  const response = await cfg.fetchImpl(cfg.baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Platform-Key': cfg.key },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || ('Wallet request failed: HTTP ' + response.status));
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
async function walletHold(identity, amountPaisa, serviceCode, idempotencyKey, options = {}) {
  const resolved = identity && typeof identity === 'object' ? identity : { phone: String(identity || '') };
  if (!Number.isInteger(Number(resolved.userId)) || Number(resolved.userId) <= 0) {
    throw new Error('Verified Platform User ID ????? ?????; ?????????? ???? Wallet hold ???? ???? ??????');
  }
  const data = await walletRequest('/api/internal/bot/hold', {
    userId: Number(resolved.userId), phone: resolved.phone || undefined,
    amountPaisa, serviceCode, idempotencyKey
  }, options);
  return { ...data, reservationKey: data.holdId, balance: data.balancePaisa == null ? undefined : data.balancePaisa / 100 };
}
async function walletSettle(holdId, success, jobId, options = {}) {
  return walletRequest('/api/internal/bot/settle', { holdId, success: success === true, jobId }, options);
}
module.exports.walletHold = walletHold;
module.exports.walletSettle = walletSettle;

async function walletCredit(adminPhone, phone, amountPaisa, options = {}) {
  return walletRequest('/api/internal/bot/credit', { adminPhone, phone, amountPaisa }, options);
}
module.exports.walletCredit = walletCredit;
