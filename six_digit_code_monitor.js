const fs = require('fs');
const path = require('path');

function normalizeDigits(value) {
  return String(value ?? '')
    .replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function dayKey(date = new Date()) {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
}

class SixDigitCodeMonitor {
  constructor(config, client) {
    this.config = config;
    this.client = client;
    this.dbFile = path.resolve(__dirname, config.SIX_DIGIT_CODE_DB_FILE || 'six_digit_code_counts.json');
    this.days = new Map(); // yyyy-mm-dd -> { codes, bySource, updatedAt }
    this.timer = null;
    this.load();
  }

  enabled() { return this.config.SIX_DIGIT_CODE_MONITOR_ENABLED !== false; }

  monitoredIds() {
    return new Set((this.config.SIX_DIGIT_CODE_MONITOR_IDS || []).map(String));
  }

  reportRecipients() {
    const explicit = Array.isArray(this.config.SIX_DIGIT_CODE_REPORT_RECIPIENTS) ? this.config.SIX_DIGIT_CODE_REPORT_RECIPIENTS : [];
    const fallback = Array.isArray(this.config.ORDER_ADMIN_NUMBERS) ? this.config.ORDER_ADMIN_NUMBERS : [];
    return [...new Set([...explicit, ...fallback].map(v => String(v || '').includes('@') ? String(v) : (String(v || '') ? `${String(v)}@c.us` : '')).filter(Boolean))];
  }

  load() {
    try {
      if (!fs.existsSync(this.dbFile)) return;
      const data = JSON.parse(fs.readFileSync(this.dbFile, 'utf8'));
      for (const [day, value] of Object.entries(data.days || {})) {
        this.days.set(day, value && typeof value === 'object' ? value : { codes: {} });
      }
    } catch (e) {
      console.log('⚠️ Six-digit code DB load:', e.message);
    }
  }

  save() {
    try {
      const days = {};
      for (const [day, value] of this.days.entries()) days[day] = value;
      fs.writeFileSync(this.dbFile, JSON.stringify({ days }, null, 2), 'utf8');
    } catch (e) {
      console.log('⚠️ Six-digit code DB save:', e.message);
    }
  }

  extractExactSixDigitCodes(text) {
    const normalized = normalizeDigits(text);
    const matches = normalized.match(/(?<!\d)\d{6}(?!\d)/g) || [];
    return [...new Set(matches)];
  }

  recordMessage(message) {
    if (!this.enabled() || !message) return [];
    const source = String(message.from || '').trim();
    // Keep the existing LID regression behavior: an explicitly monitored ID
    // is counted even when WhatsApp exposes the event as fromMe=true.
    if (!this.monitoredIds().has(source)) return [];
    const codes = this.extractExactSixDigitCodes(message.body || '');
    if (!codes.length) return [];

    const day = dayKey();
    const data = this.days.get(day) || { codes: {}, bySource: {}, updatedAt: Date.now() };
    data.codes ||= {};
    data.bySource ||= {};
    data.bySource[source] ||= { count: 0, codes: {} };
    data.bySource[source].count += codes.length;

    for (const code of codes) {
      if (!data.codes[code]) data.codes[code] = { sources: [], firstSeenAt: Date.now() };
      if (!data.codes[code].sources.includes(source)) data.codes[code].sources.push(source);
      data.codes[code].lastSeenAt = Date.now();
      data.bySource[source].codes[code] = Number(data.bySource[source].codes[code] || 0) + 1;
    }
    data.updatedAt = Date.now();
    this.days.set(day, data);
    this.save();
    return codes;
  }

  reportForDay(day) {
    const data = this.days.get(day) || { codes: {}, bySource: {} };
    const codes = Object.keys(data.codes || {}).sort();
    const bySource = data.bySource || {};
    return { day, count: codes.length, codes, details: data.codes || {}, bySource }; 
  }

  async sendDailyReport(day) {
    const report = this.reportForDay(day);
    const recipients = this.reportRecipients();
    if (!recipients.length) {
      console.log(`📊 SIX-DIGIT DAILY REPORT ${day} → ${report.count} unique code(s); no recipient configured.`);
      return report;
    }

    const lines = [
      '📊 ৬-ডিজিট কোডের দৈনিক হিসাব',
      `📅 তারিখ: ${day}`,
      `🔢 মোট Unique Code: ${report.count}`,
      ''
    ];
    if (report.codes.length) {
      lines.push(...report.codes.map((code, i) => `${i + 1}. ${code}`));
    } else {
      lines.push('কোনো ৬-ডিজিট কোড পাওয়া যায়নি।');
    }
    lines.push('', '👤 Personal ID অনুযায়ী OTP হিসাব:');
    const sourceEntries = Object.entries(report.bySource || {});
    if (sourceEntries.length) {
      for (const [source, info] of sourceEntries) lines.push(`${source} = ${info.count} টি`);
    } else lines.push('কোনো Personal ID পাওয়া যায়নি।');

    const text = lines.join('\n');
    for (const recipient of recipients) {
      try { await this.client.sendMessage(recipient, text); }
      catch (e) { console.log(`❌ Six-digit report send → ${recipient}:`, e.message); }
    }
    return report;
  }

  scheduleNextReport() {
    if (!this.enabled()) return;
    if (this.timer) clearTimeout(this.timer);

    const now = new Date();
    const target = new Date(now);
    target.setHours(1, 0, 0, 0);
    if (target <= now) target.setDate(target.getDate() + 1);

    const delay = Math.max(1000, target.getTime() - now.getTime());
    this.timer = setTimeout(async () => {
      try {
        const previous = new Date();
        previous.setDate(previous.getDate() - 1);
        await this.sendDailyReport(dayKey(previous));
      } finally {
        this.scheduleNextReport();
      }
    }, delay);
  }

  start() {
    this.scheduleNextReport();
    console.log('🕐 SIX-DIGIT CODE MONITOR → 01:00 Asia/Dhaka daily report scheduled');
  }
}

module.exports = { SixDigitCodeMonitor };
