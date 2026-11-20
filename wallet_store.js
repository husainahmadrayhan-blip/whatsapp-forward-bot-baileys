const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, 'wallet_data.json');
const PRICE = Math.max(0, Number(process.env.PDF_CHARGE || 20));

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      users: Array.isArray(data.users) ? data.users : [],
      transactions: Array.isArray(data.transactions) ? data.transactions : [],
      tokens: Array.isArray(data.tokens) ? data.tokens : []
    };
  } catch (_) {
    return { users: [], transactions: [], tokens: [] };
  }
}
function save(data) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}
function normalizeUserId(value) {
  return String(value || '').trim();
}
function ensureUser(userId) {
  const id = normalizeUserId(userId);
  if (!id) throw new Error('Invalid user id');
  const data = load();
  let user = data.users.find(x => x.userId === id);
  if (!user) {
    user = { userId: id, balance: 0, createdAt: Date.now(), updatedAt: Date.now() };
    data.users.push(user);
    save(data);
  }
  return user;
}
function getUser(userId) {
  const data = load();
  return data.users.find(x => x.userId === normalizeUserId(userId)) || null;
}
function getBalance(userId) {
  return Number(getUser(userId)?.balance || 0);
}
function issueToken(userId) {
  ensureUser(userId);
  const data = load();
  const token = crypto.randomBytes(24).toString('hex');
  data.tokens = data.tokens.filter(x => x.userId !== userId);
  data.tokens.push({ token, userId, createdAt: Date.now() });
  save(data);
  return token;
}
function userFromToken(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  const data = load();
  const row = data.tokens.find(x => x.token === t);
  return row ? getUser(row.userId) : null;
}
function listTransactions(userId, limit = 100) {
  const data = load();
  return data.transactions.filter(x => x.userId === normalizeUserId(userId)).slice(-limit).reverse();
}
function canCharge(userId, amount = PRICE) {
  return getBalance(userId) >= Number(amount);
}
function chargeOnce(userId, transactionId, amount = PRICE, meta = {}) {
  const id = normalizeUserId(userId);
  const txid = String(transactionId || '').trim();
  const charge = Number(amount);
  if (!id || !txid || !Number.isFinite(charge) || charge < 0) throw new Error('Invalid charge');
  const data = load();
  const existing = data.transactions.find(x => x.transactionId === txid && x.type === 'pdf_charge');
  if (existing) return { ok: true, charged: false, duplicate: true, balance: Number(data.users.find(x => x.userId === id)?.balance || 0), transaction: existing };
  const user = data.users.find(x => x.userId === id);
  if (!user) throw new Error('User not found');
  if (Number(user.balance) < charge) throw new Error('Insufficient balance');
  user.balance = Number((Number(user.balance) - charge).toFixed(2));
  user.updatedAt = Date.now();
  const transaction = {
    transactionId: txid,
    userId: id,
    type: 'pdf_charge',
    amount: -charge,
    balanceAfter: user.balance,
    status: 'success',
    meta,
    createdAt: Date.now()
  };
  data.transactions.push(transaction);
  save(data);
  return { ok: true, charged: true, duplicate: false, balance: user.balance, transaction };
}
function adjustBalance(userId, amount, note = 'Admin balance adjustment') {
  const id = normalizeUserId(userId);
  const delta = Number(amount);
  if (!id || !Number.isFinite(delta)) throw new Error('Invalid balance adjustment');
  const data = load();
  let user = data.users.find(x => x.userId === id);
  if (!user) {
    user = { userId: id, balance: 0, createdAt: Date.now(), updatedAt: Date.now() };
    data.users.push(user);
  }
  const next = Number((Number(user.balance) + delta).toFixed(2));
  if (next < 0) throw new Error('Balance cannot be negative');
  user.balance = next;
  user.updatedAt = Date.now();
  data.transactions.push({
    transactionId: `ADJ-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    userId: id,
    type: delta >= 0 ? 'recharge' : 'admin_debit',
    amount: delta,
    balanceAfter: next,
    status: 'success',
    meta: { note },
    createdAt: Date.now()
  });
  save(data);
  return user;
}
function listUsers() {
  return load().users.slice().sort((a, b) => String(a.userId).localeCompare(String(b.userId)));
}
module.exports = { PRICE, ensureUser, getUser, getBalance, issueToken, userFromToken, listTransactions, canCharge, chargeOnce, adjustBalance, listUsers };
