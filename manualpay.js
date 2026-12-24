// fix red by susup
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import * as CFG from './config.js';
import { cleanText } from './textclean.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));


function resolveQrisSource() {
  const raw = String(process.env.MANUAL_QRIS_IMAGE || CFG.MANUALPAY_QRIS_IMAGE || 'assets/qris.jpg').trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  return path.isAbsolute(raw) ? raw : path.resolve(__dirname, raw);
}
const isUrlSource = (v) => /^https?:\/\//i.test(String(v || ''));

export const MANUALPAY = {
  // Gambar QRIS owner (yang dikirim ke buyer)
  QRIS_IMAGE: resolveQrisSource(),

  // Batas waktu buyer kirim bukti setelah dapat QRIS (menit)
  PROOF_WINDOW_MIN: Number(process.env.MANUAL_PROOF_WINDOW_MIN || 60),
  // Maksimal order manual yang boleh nunggu ACC per user (anti spam)
  MAX_WAITING_PER_USER: 3,
  // Bukti transfer lama dihapus otomatis setelah N hari
  PROOF_KEEP_DAYS: 30,
  MAX_PROOF_BYTES: 8 * 1024 * 1024,

  PROOF_DIR: path.join('database', 'manual_proofs'),
  HASH_FILE: path.join('database', 'manual_hashes.json'),
  MSGMAP_FILE: path.join('database', 'manualpay_msgmap.json'),
};

const ORDER_ID_RE = /\bORD[A-Z0-9]{6,29}\b/i;

let D = null; // dependency dari index.js
const proofLock = new Set();
const notifyLock = new Set();
const tgLock = new Set();

// ───────────────────────── util kecil ─────────────────────────
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function fmtTime(ms) {
  return new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
}

function isManualOrder(o) { return !!o && o.gateway === 'manual'; }

// Nomor harus pakai kode negara (6281xxx untuk Indonesia, 8170xxx untuk Jepang, dst).
// Satu-satunya yang ditebak: awalan 0 dianggap format lokal Indonesia (0812xxx jadi 62812xxx).
function normNum(raw) {
  let n = String(raw ?? '').replace(/\D/g, '');
  if (n.startsWith('00')) n = n.slice(2);
  else if (n.startsWith('0')) n = '62' + n.slice(1);
  return n;
}

const configBotNumber = () => normNum(CFG.MANUALPAY_BOT_NUMBER || '');
const SETTINGS_FILE = path.join('database', 'manualpay_settings.json');
// Nomor yang diganti lewat "/paywa nomor ..." disimpan di sini supaya tidak perlu edit config.js dan restart.
// Kalau MANUALPAY_BOT_NUMBER di config.js diubah kemudian, config yang menang.
function botNumberOverride() {
  const st = readJson(SETTINGS_FILE, {});
  if (st.botNumber && st.configAtSet === configBotNumber()) return normNum(st.botNumber);
  return null;
}
const botNumber = () => botNumberOverride() || configBotNumber();
const ownerNumbers = () => {
  const raw = CFG.MANUALPAY_OWNER_NUMBERS ?? (CFG.MANUALPAY_OWNER_NUMBER ? [CFG.MANUALPAY_OWNER_NUMBER] : []);
  return [...new Set((Array.isArray(raw) ? raw : [raw]).map(normNum).filter(Boolean))];
};
const payWaSessionDir = () => path.join(process.cwd(), 'sessions', `pay_${botNumber()}`);

function findAwaitingOrder(userId) {
  const orders = D.getOrders();
  let best = null;
  for (const [id, o] of Object.entries(orders)) {
    if (!isManualOrder(o) || String(o.userId) !== String(userId)) continue;
    if (o.manual?.status !== 'awaiting_proof') continue;
    if (!best || (o.createdAt || 0) > (best[1].createdAt || 0)) best = [id, o];
  }
  return best;
}

async function cleanupQrisMessage(o) {
  if (!o?.chatId || !o?.msgId) return;
  try { await D.bot.telegram.unpinChatMessage(o.chatId, o.msgId); } catch {}
  try { await D.bot.telegram.deleteMessage(o.chatId, o.msgId); } catch {}
}

// ───────────────────────── QRIS (config.js atau /setqris) ─────────────────────────
// Return input foto untuk Telegram: link (string), atau { source: Buffer } kalau file lokal. null kalau tidak ada.
function loadQrisPhoto() {
  const src = MANUALPAY.QRIS_IMAGE;
  if (isUrlSource(src)) return src;
  try { if (fs.existsSync(src) && fs.statSync(src).isFile()) return { source: fs.readFileSync(src) }; } catch {}
  return null;
}

// ───────────────────────── buat order manual ─────────────────────────
export async function startManualPayment(ctx, productKey) {
  const product = D.loadPricing()[productKey];
  if (!product) return ctx.reply('❌ Produk tidak ditemukan.');
  const qrisPhoto = loadQrisPhoto();
  if (!qrisPhoto) {
    return ctx.reply('❌ QRIS belum tersedia. Hubungi admin.');
  }

  const userId = ctx.from.id;
  const username = ctx.from.username || null;
  const firstName = ctx.from.first_name || null;

  const mine = Object.entries(D.getOrders()).filter(([, o]) => isManualOrder(o) && String(o.userId) === String(userId));
  const waiting = mine.filter(([, o]) => o.manual?.status === 'waiting_confirm');
  if (waiting.length >= MANUALPAY.MAX_WAITING_PER_USER) {
    return ctx.reply(
      `<blockquote>⏳ <b>MASIH ADA ORDER MENUNGGU</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `Kamu punya <b>${waiting.length}</b> order yang bukti transfernya lagi dicek admin.\n` +
      `Tunggu konfirmasi dulu ya, atau hubungi admin.</blockquote>`,
      { parse_mode: 'HTML' });
  }

  // Order lama yang belum kirim bukti dibatalkan, biar bukti tidak nyasar ke order yang salah
  for (const [oldId, old] of mine.filter(([, o]) => o.manual?.status === 'awaiting_proof')) {
    D.deleteOrder(oldId);
    D.upsertTransactionHistory(oldId, { status: 'CANCELLED', cancelledAt: Date.now() });
    await cleanupQrisMessage(old);
  }

  const amount = D.getEffectivePrice(product.amount);
  const orderId = D.genOrderId(userId);
  const duration = D.hoursLabel(product.hours);
  const expiresAt = Date.now() + MANUALPAY.PROOF_WINDOW_MIN * 60 * 1000;

  const caption =
    `<blockquote>🔔 <b>PEMBAYARAN MANUAL QRIS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📦 Produk : <b>${D.esc(product.label)}</b>\n⏱ Durasi : ${D.esc(duration)}\n` +
    `💰 Total  : <b>${D.rupiah(amount)}</b>\n🆔 Order  : <code>${D.esc(orderId)}</code>\n` +
    `⏰ Kirim bukti sebelum: ${D.esc(fmtTime(expiresAt))}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `1️⃣ Scan QRIS di gambar (DANA / OVO / GOPAY / Bank)\n` +
    `2️⃣ Isi nominal <b>tepat ${D.rupiah(amount)}</b>\n` +
    `3️⃣ Kirim <b>screenshot bukti transfer</b> ke chat ini\n` +
    `4️⃣ Tunggu admin ACC, akses aktif otomatis ✅</blockquote>`;

  const sent = await ctx.replyWithPhoto(qrisPhoto, {
    caption, parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[D.btn('❌ BATAL BAYAR', `mpcancel_${orderId}`, 'danger')]] },
  });
  try { await D.bot.telegram.pinChatMessage(sent.chat.id, sent.message_id, { disable_notification: false }); } catch {}

  const createdAt = Date.now();
  D.saveOrder(orderId, {
    userId, username, firstName,
    chatId: sent.chat.id, msgId: sent.message_id,
    amount, checkAmount: amount,
    productKey, productLabel: product.label, duration,
    createdAt, gateway: 'manual', gwRef: null,
    manual: { status: 'awaiting_proof', expiresAt },
  });
  D.upsertTransactionHistory(orderId, {
    userId, username, amount, checkAmount: amount,
    productKey, productLabel: product.label, duration,
    gateway: 'manual', status: 'PENDING', createdAt,
  });
  await D.notifyQrisCreated(userId, username, product.label, amount, orderId, 'manual');
}

// ───────────────────────── terima bukti transfer (Telegram) ─────────────────────────
async function handleProof(ctx, found, fileId, fileSize, ext) {
  const [orderId] = found;
  if (proofLock.has(orderId)) return;
  proofLock.add(orderId);
  let accepted = false;
  try {
    if (fileSize && fileSize > MANUALPAY.MAX_PROOF_BYTES) {
      return ctx.reply('<blockquote>❌ Foto terlalu besar. Maksimal 8 MB, kirim ulang screenshot-nya.</blockquote>', { parse_mode: 'HTML' });
    }

    const link = await D.bot.telegram.getFileLink(fileId);
    const res = await fetch(String(link));
    if (!res.ok) throw new Error(`download ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MANUALPAY.MAX_PROOF_BYTES) throw new Error('file terlalu besar');

    // baca ulang: statusnya bisa berubah selama download (batal / kadaluarsa)
    const cur = D.getOrders()[orderId];
    if (!isManualOrder(cur) || cur.manual?.status !== 'awaiting_proof') return;

    fs.mkdirSync(MANUALPAY.PROOF_DIR, { recursive: true });
    const proofFile = path.join(MANUALPAY.PROOF_DIR, `${orderId}.${ext}`);
    fs.writeFileSync(proofFile, buf);

    // deteksi bukti yang sama persis dipakai ulang di order lain
    const hash = sha256(buf);
    const hashes = readJson(MANUALPAY.HASH_FILE, {});
    const prev = hashes[hash];
    const dupOf = prev && prev.orderId !== orderId ? prev.orderId : null;
    hashes[hash] = { orderId, at: Date.now() };
    const keys = Object.keys(hashes);
    if (keys.length > 500) {
      keys.sort((a, b) => (hashes[a].at || 0) - (hashes[b].at || 0))
        .slice(0, keys.length - 500).forEach(k => delete hashes[k]);
    }
    writeJson(MANUALPAY.HASH_FILE, hashes);

    cur.manual = {
      ...cur.manual,
      status: 'waiting_confirm',
      proofFile, proofAt: Date.now(), proofHash: hash,
      dupOf, waNotifiedAt: null,
    };
    D.saveOrder(orderId, cur);
    accepted = true;

    // tombol batal sudah tidak relevan setelah bukti terkirim
    try { await D.bot.telegram.editMessageReplyMarkup(cur.chatId, cur.msgId, undefined, { inline_keyboard: [] }); } catch {}

    await ctx.reply(
      `<blockquote>✅ <b>BUKTI DITERIMA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `🆔 Order  : <code>${D.esc(orderId)}</code>\n💰 Nominal: <b>${D.rupiah(cur.amount)}</b>\n` +
      `⏳ Lagi dicek admin. Akses aktif otomatis setelah di-ACC,\nnotifikasinya masuk ke chat ini.</blockquote>`,
      { parse_mode: 'HTML' });
  } catch (e) {
    console.error('[manualpay] gagal terima bukti:', e?.message || e);
    try {
      await ctx.reply('<blockquote>❌ Gagal menerima bukti. Coba kirim ulang screenshot-nya.</blockquote>', { parse_mode: 'HTML' });
    } catch {}
  } finally {
    proofLock.delete(orderId);
  }
  // Teruskan ke WhatsApp owner. Kalau WA lagi putus, akan dikirim otomatis begitu tersambung lagi.
  if (accepted) { notifyOwnerTG(orderId).catch(() => {}); notifyOwnerWA(orderId).catch(() => {}); }
}

// ───────────────────────── ACC / TOLAK ─────────────────────────
export async function manualApprove(orderId, by = 'WhatsApp') {
  const id = String(orderId || '').trim().toUpperCase();
  const order = D.getOrders()[id];
  if (!isManualOrder(order)) {
    const h = D.getHistoryEntries().find(x => String(x?.orderId || '').toUpperCase() === id);
    if (h) return { ok: false, error: 'already_processed', status: h.status };
    return { ok: false, error: 'not_found' };
  }
  const info = { orderId: id, userId: order.userId, username: order.username || null, productLabel: order.productLabel, amount: order.amount };
  const done = await D.finalizePaidOrder(id, order, 'manual-wa');
  if (!done) return { ok: false, error: 'busy' };
  D.upsertTransactionHistory(id, { approvedBy: by, approvedAt: Date.now() });
  // Teruskan bukti TF ke grup / saluran / Status WhatsApp (diatur di config.js). Tidak menghalangi balasan ACC.
  try { queueForward(id, order); flushForwards().catch(() => {}); } catch (e) { console.error('[manualpay] forward gagal diantre:', e?.message || e); }
  return { ok: true, order: info };
}

export async function manualReject(orderId, reason = '', by = 'WhatsApp') {
  const id = String(orderId || '').trim().toUpperCase();
  const order = D.getOrders()[id];
  if (!isManualOrder(order)) {
    const h = D.getHistoryEntries().find(x => String(x?.orderId || '').toUpperCase() === id);
    if (h) return { ok: false, error: 'already_processed', status: h.status };
    return { ok: false, error: 'not_found' };
  }
  const info = { orderId: id, userId: order.userId, username: order.username || null, productLabel: order.productLabel, amount: order.amount };
  const why = String(reason || '').trim().slice(0, 200);

  D.deleteOrder(id);
  D.upsertTransactionHistory(id, {
    userId: order.userId, username: order.username || null,
    amount: order.amount || 0, productKey: order.productKey || null,
    productLabel: order.productLabel || null, gateway: 'manual',
    status: 'REJECTED', rejectReason: why || null, rejectedBy: by,
    createdAt: order.createdAt || Date.now(),
  });
  await cleanupQrisMessage(order);
  try {
    await D.sendRichTelegramMessage(order.chatId,
      `<blockquote>❌ <b>PEMBAYARAN DITOLAK</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `🆔 Order : <code>${D.esc(id)}</code>\n` +
      `📋 Alasan: ${D.esc(why || 'Bukti transfer tidak valid')}\n\n` +
      `Kalau kamu merasa sudah bayar, hubungi admin dan sertakan Order ID di atas:\n${D.esc(D.CONTACT_ADMIN_1)}</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  return { ok: true, order: info };
}

export async function expireStaleOrders() {
  const now = Date.now();
  for (const [id, o] of Object.entries(D.getOrders())) {
    if (!isManualOrder(o) || o.manual?.status !== 'awaiting_proof') continue;
    if (!o.manual?.expiresAt || o.manual.expiresAt > now) continue;
    D.deleteOrder(id);
    D.upsertTransactionHistory(id, { status: 'EXPIRED', expiredAt: now });
    await cleanupQrisMessage(o);
    try {
      await D.sendRichTelegramMessage(o.chatId,
        `<blockquote>⏰ <b>ORDER KADALUARSA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `🆔 <code>${D.esc(id)}</code>\nBukti transfer tidak dikirim dalam ${MANUALPAY.PROOF_WINDOW_MIN} menit.\n\n` +
        `Kalau kamu sudah terlanjur bayar, hubungi admin dengan Order ID di atas:\n${D.esc(D.CONTACT_ADMIN_1)}</blockquote>`,
        { parse_mode: 'HTML' });
    } catch {}
  }
}

function pruneOldProofs() {
  try {
    const cutoff = Date.now() - MANUALPAY.PROOF_KEEP_DAYS * 86400000;
    for (const f of fs.readdirSync(MANUALPAY.PROOF_DIR)) {
      const p = path.join(MANUALPAY.PROOF_DIR, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch {}
}


// ───────────────────────── ACC lewat Telegram ─────────────────────────
async function notifyOwnerTG(orderId) {
  if (tgLock.has(orderId)) return false;
  tgLock.add(orderId);
  try {
    const o = D.getOrders()[orderId];
    if (!isManualOrder(o) || o.manual?.status !== 'waiting_confirm' || o.manual?.tgNotifiedAt) return false;
    const m = o.manual || {};
    const who = [o.firstName, o.username ? `@${o.username}` : null].filter(Boolean).join(' ') || '-';
    const caption =
      `<blockquote>💳 <b>BUKTI PEMBAYARAN MANUAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `🆔 Order : <code>${D.esc(orderId)}</code>\n👤 Buyer : ${D.esc(who)}\n🔢 TG ID : <code>${D.esc(String(o.userId))}</code>\n` +
      `📦 Produk : ${D.esc(o.productLabel || '-')}\n⏱ Durasi : ${D.esc(o.duration || '-')}\n💰 Nominal : <b>${D.rupiah(o.amount)}</b>\n` +
      `🕐 Bukti masuk : ${D.esc(fmtTime(m.proofAt || Date.now()))}` +
      (m.dupOf ? `\n\n⚠️ <b>Foto bukti sama persis dengan order ${D.esc(m.dupOf)}.</b> Cek mutasi dulu!` : '') +
      `</blockquote>`;
    const reply_markup = { inline_keyboard: [[
      { text: '✅ ACC', callback_data: `mpa_${orderId}` },
      { text: '❌ TOLAK', callback_data: `mpr_${orderId}` },
    ]] };
    if (m.proofFile && fs.existsSync(m.proofFile)) {
      await D.bot.telegram.sendPhoto(D.OWNER_ID, { source: fs.readFileSync(m.proofFile) }, { caption, parse_mode: 'HTML', reply_markup });
    } else {
      await D.bot.telegram.sendMessage(D.OWNER_ID, caption + '\n⚠️ File bukti tidak ditemukan di server.', { parse_mode: 'HTML', reply_markup });
    }
    const cur = D.getOrders()[orderId];
    if (isManualOrder(cur)) { cur.manual = { ...cur.manual, tgNotifiedAt: Date.now() }; D.saveOrder(orderId, cur); }
    return true;
  } catch (e) {
    console.error('[manualpay] gagal kirim bukti ke Telegram owner:', e?.message || e);
    return false;
  } finally {
    tgLock.delete(orderId);
  }
}


export function cleanWaContent(content) {
  if (!content || typeof content !== 'object') return content;
  if (content.__keepStyle) { const { __keepStyle, ...keep } = content; return keep; } // caption berhias (forward) dibiarkan apa adanya
  const out = { ...content };
  for (const k of ['text', 'caption', 'footer']) if (typeof out[k] === 'string') out[k] = cleanText(out[k]);
  return out;
}

// ═════════════════════════ WHATSAPP (ACC / TOLAK) ═════════════════════════
let pay = null; // { sock, status: 'connecting'|'connected'|'disconnected', stopped }
const trustedChats = new Set(); // hanya chat yang sebelumnya terverifikasi sebagai owner
const seenMsg = new Map(); // message ID -> timestamp (dedupe dengan TTL)
const wiredSockets = new WeakSet();


class RetryCache {
  constructor(ttlMs = 5 * 60 * 1000) { this.ttl = ttlMs; this.m = new Map(); }
  get(k) { const e = this.m.get(k); if (!e) return undefined; if (e.exp < Date.now()) { this.m.delete(k); return undefined; } return e.v; }
  set(k, v) { this.m.set(k, { v, exp: Date.now() + this.ttl }); if (this.m.size > 2000) this.m.delete(this.m.keys().next().value); return true; }
  del(k) { return this.m.delete(k) ? 1 : 0; }
  flushAll() { this.m.clear(); }
}
const sentCache = new Map(); // message ID yang dikirim bot -> isi pesan (dipakai getMessage)
function cacheSent(sent) {
  if (!sent?.key?.id || !sent.message) return;
  sentCache.set(sent.key.id, sent.message);
  if (sentCache.size > 500) sentCache.delete(sentCache.keys().next().value);
}


const payLog = (() => {
  const show = (level, obj, msg) => {
    const text = [typeof msg === 'string' ? msg : '', obj?.err?.message, obj?.error?.message, obj?.message].filter(Boolean).join(' | ');
    if (/decrypt|bad mac|no session|no matching|prekey|pre-key|retry|invalid|session/i.test(text)) {
      console.warn(`[manualpay] baileys ${level}: ${text.slice(0, 200)}`);
    }
  };
  const l = {
    level: 'warn', levels: { values: { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 }, labels: {} },
    trace() {}, debug() {}, info() {}, silent() {},
    warn: (o, m) => show('warn', o, m), error: (o, m) => show('error', o, m), fatal: (o, m) => show('fatal', o, m),
    isLevelEnabled: () => false, bindings: () => ({}), flush() {}, child() { return l; },
  };
  return l;
})();

// Pesan yang gagal didekripsi (stubType 2 = CIPHERTEXT): tunggu retry dari WA, kalau tidak datang kabari owner.
const stubPending = new Map(); // message ID -> timeout
const stubNoticeAt = new Map(); // chat -> waktu notice terakhir
const STUB_CIPHERTEXT = 2;
const stubHits = [];
let lastHealAt = 0;

async function collectJidInfo(sock, msg) {
  const rawJids = [
    msg.key?.remoteJidAlt, msg.key?.remoteJid,
    msg.key?.participantAlt, msg.key?.participant,
    msg.key?.senderPn, msg.key?.participantPn,
    msg.senderPn, msg.participantPn,
  ].filter((v, i, a) => typeof v === 'string' && v && a.indexOf(v) === i);
  const ids = new Set();
  for (const jid of rawJids) {
    const n = phoneNumberFromJid(jid);
    if (n) ids.add(n);
    if (jid.endsWith('@lid')) {
      const resolved = await resolveJidFromSocket(sock, jid);
      const mapped = phoneNumberFromJid(resolved);
      if (mapped) ids.add(mapped);
    }
  }
  return { rawJids, ids };
}

async function handleUndecryptable(sock, msg, upsertType) {
  const id = msg.key?.id;
  const remoteJid = msg.key?.remoteJid;
  if (!id || !remoteJid || msg.key?.fromMe) return;
  if (['@g.us', '@broadcast', '@newsletter'].some(s => remoteJid.endsWith(s))) return;
  console.warn(`[manualpay] pesan gagal didekripsi (CIPHERTEXT), menunggu retry dari WA: type=${upsertType}, lid=${remoteJid.endsWith('@lid')}`);

  const { rawJids, ids } = await collectJidInfo(sock, msg);
  const matched = [...ids].find(n => ownerNumbers().includes(n));
  if (!matched && !trustedChats.has(remoteJid)) return; // bukan owner, jangan dibalas
  if (stubPending.has(id)) return;

 
  const nowT = Date.now();
  stubHits.push(nowT);
  while (stubHits.length && nowT - stubHits[0] > 180000) stubHits.shift();
  
  if (CFG.MANUALPAY_AUTOHEAL === true && stubHits.length >= 2 && nowT - lastHealAt > 30 * 60 * 1000) {
    lastHealAt = nowT; stubHits.length = 0;
    const removed = purgeSignalSessions();
    console.warn(`[manualpay] sesi enkripsi rusak, auto-heal: ${removed} file dibersihkan, menyambung ulang`);
    stopPayWA(false); trustedChats.clear();
    D.sendRichTelegramMessage(D.OWNER_ID, `<blockquote>🧹 <b>WA PEMBAYARAN DIPERBAIKI OTOMATIS</b>\nSesi enkripsi rusak, direset (${removed} file). Pairing aman.\nBukti baru tetap bisa di-ACC lewat tombol Telegram.</blockquote>`, { parse_mode: 'HTML' }).catch(() => {});
    connectPayWA(null).catch(() => {});
    return;
  }

  const t = setTimeout(async () => {
    stubPending.delete(id);
    const last = stubNoticeAt.get(remoteJid) || 0;
    if (Date.now() - last < 20000) return;
    stubNoticeAt.set(remoteJid, Date.now());
    let chat = remoteJid;
    const phoneChat = rawJids.find(j => isDirectPhoneJid(j) && phoneNumberFromJid(j) === matched);
    if (phoneChat) chat = phoneChat;
    try {
      await sock.sendMessage(chat, { text:
        `⚠️ *Pesan/tombol kamu barusan gagal dibaca bot* (dekripsi WhatsApp), jadi belum diproses.\n\n` +
        `Coba kirim lagi sekali. Kalau tetap gagal, ACC lewat tombol di Telegram dulu.\n\n` + waList() });
    } catch (e) { console.error('[manualpay] gagal kirim notice dekripsi:', e?.message || e); }
  }, 8000);
  t.unref?.();
  stubPending.set(id, t);
}

const toJid = (n) => `${n}@s.whatsapp.net`;
const rp = (n) => `Rp ${Number(n || 0).toLocaleString('id-ID')}`;
const isDirectPhoneJid = (jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');

function phoneNumberFromJid(jid) {
  if (!jid || typeof jid !== 'string') return null;
  const at = jid.lastIndexOf('@');
  if (at < 1) return null;
  const server = jid.slice(at + 1);
  // Angka pada @lid bukan nomor telepon dan tidak boleh dipakai untuk otorisasi owner.
  if (server === 'lid' || ['g.us', 'broadcast', 'newsletter'].includes(server)) return null;
  if (server !== 's.whatsapp.net' && server !== 'c.us') return null;
  const user = jid.slice(0, at).split(':')[0].replace(/\D/g, '');
  return user ? normNum(user) : null;
}

// LID yang sudah terbukti milik owner / dipelajari dari event WhatsApp. Disimpan di database supaya tahan restart.
const learnedLid = new Map(); // lid user -> nomor HP
const lidUserOf = (jid) => String(jid || '').split('@')[0].split(':')[0];
function persistedLidOwners() {
  const v = readJson(SETTINGS_FILE, {}).lidOwners;
  return v && typeof v === 'object' ? v : {};
}
function rememberLidOwner(lidJid, number) {
  const u = lidUserOf(lidJid);
  if (!u || !number) return;
  learnedLid.set(u, number);
  try {
    const st = readJson(SETTINGS_FILE, {});
    const cur = st.lidOwners && typeof st.lidOwners === 'object' ? st.lidOwners : {};
    if (cur[u] === number) return;
    cur[u] = number;
    writeJson(SETTINGS_FILE, { ...st, lidOwners: cur });
  } catch (e) { console.warn('[manualpay] gagal simpan LID owner:', e?.message || e); }
}
function learnContact(c) {
  try {
    if (!c || typeof c !== 'object') return;
    const pairs = [[c.lid, c.id], [c.id, c.phoneNumber || c.pn], [c.lid, c.jid], [c.lid, c.pn]];
    for (const [a, b] of pairs) {
      if (typeof a === 'string' && typeof b === 'string' && a.endsWith('@lid') && isDirectPhoneJid(b)) {
        const n = phoneNumberFromJid(b);
        if (n) learnedLid.set(lidUserOf(a), n);
      }
    }
  } catch {}
}

async function resolveJidFromSocket(sock, jid) {
  if (!jid || typeof jid !== 'string') return null;
  if (!jid.endsWith('@lid')) return jid;

  // 0) peta yang sudah dipelajari / terbukti sebelumnya
  const known = learnedLid.get(lidUserOf(jid)) || persistedLidOwners()[lidUserOf(jid)];
  if (known) return toJid(known);

  // 0b) mapping LID bawaan Baileys v7 di key store sesi
  try {
    const u = lidUserOf(jid);
    const got = await sock?.authState?.keys?.get?.('lid-mapping', [`${u}_reverse`]);
    const pn = got?.[`${u}_reverse`];
    if (pn) return `${String(pn).split('@')[0].split(':')[0]}@s.whatsapp.net`;
  } catch {}

  // Ikuti pola resolver pada SC referensi: signalRepository/repository, lalu contacts store.
  try {
    const repo = sock?.signalRepository || sock?.repository;
    if (typeof repo?.lidMapping?.getPNForLID === 'function') {
      const pn = await repo.lidMapping.getPNForLID(jid);
      if (pn && !String(pn).endsWith('@lid')) return String(pn);
    }
  } catch (e) {
    console.warn('[manualpay] resolver LID repository gagal:', e?.message || e);
  }

  try {
    const contacts = sock?.store?.contacts;
    if (contacts && typeof contacts === 'object') {
      for (const [pnJid, contact] of Object.entries(contacts)) {
        if ((contact?.lid === jid || contact?.id === jid) && isDirectPhoneJid(pnJid)) return pnJid;
      }
    }
  } catch (e) {
    console.warn('[manualpay] resolver LID contacts gagal:', e?.message || e);
  }
  return null;
}

function rememberSent(messageId, orderId, to = null) {
  if (!messageId) return;
  const map = readJson(MANUALPAY.MSGMAP_FILE, {});
  map[messageId] = { orderId, at: Date.now(), ...(to ? { to: normNum(to) } : {}) };
  const keys = Object.keys(map);
  if (keys.length > 300) {
    keys.sort((a, b) => map[a].at - map[b].at).slice(0, keys.length - 300).forEach(k => delete map[k]);
  }
  try { writeJson(MANUALPAY.MSGMAP_FILE, map); } catch {}
}
const sentOrderOf = (messageId) => (messageId ? readJson(MANUALPAY.MSGMAP_FILE, {})[messageId]?.orderId || null : null);
// Nomor owner yang menerima pesan bot ini (hanya ada kalau pesan dikirim lewat notifyOwnerWA)
const sentToOf = (messageId) => (messageId ? readJson(MANUALPAY.MSGMAP_FILE, {})[messageId]?.to || null : null);

function buildOwnerCaption(id, o) {
  const m = o.manual || {};
  const who = [o.firstName, o.username ? `@${o.username}` : null].filter(Boolean).join(' ') || '-';
  let t = `💳 *BUKTI PEMBAYARAN MANUAL*\n`;
  t += `━━━━━━━━━━━━━━━━━━\n`;
  t += `🆔 Order : \`${id}\`\n`;
  t += `👤 Buyer : ${who}\n`;
  t += `🔢 TG ID : ${o.userId}\n`;
  t += `📦 Produk : ${o.productLabel}\n`;
  t += `⏱ Durasi : ${o.duration}\n`;
  t += `💰 Nominal : *${rp(o.amount)}*\n`;
  t += `🕐 Bukti masuk : ${fmtTime(m.proofAt || Date.now())}\n`;
  if (m.dupOf) t += `\n⚠️ *Foto bukti ini sama persis dengan bukti order ${m.dupOf}.* Cek mutasi dulu sebelum ACC!\n`;
  t += `━━━━━━━━━━━━━━━━━━\n`;
  t += `Balas foto ini dengan *acc* atau *tolak alasan*,\n`;
  t += `atau pakai tombol ACC dan TOLAK di pesan berikutnya.`;
  return t;
}

const ownerButtons = (orderId) => [
  { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✅ ACC', id: `mp_acc:${orderId}` }) },
  { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '❌ TOLAK', id: `mp_rej:${orderId}` }) },
];

/**
 * Kirim permintaan ACC ke satu nomor owner dalam DUA pesan:
 *   1. foto bukti transfer + detail order (pesan biasa, pasti tampil)
 *   2. pesan tombol ACC / TOLAK yang me-reply foto itu
 * Dipisah karena sebagian fork Baileys membuang gambar kalau digabung dengan tombol interaktif.
 * Return daftar ID pesan yang berhasil terkirim (kosong kalau semuanya gagal).
 */
async function sendOrderRequest(sock, jid, image, caption, orderId, ext, o) {
  const sentIds = [];
  let photoMsg = null;
  if (image) {
    try {
      photoMsg = await sock.sendMessage(jid, { image, caption });
    } catch (e) {
      console.error('[manualpay] kirim foto bukti gagal, coba sebagai file:', e?.message || e);
      try {
        const mimetype = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        photoMsg = await sock.sendMessage(jid, { document: image, mimetype, fileName: `bukti_${orderId}.${ext}`, caption });
      } catch (e2) {
        console.error('[manualpay] kirim bukti sebagai file juga gagal:', e2?.message || e2);
      }
    }
    if (photoMsg?.key?.id) sentIds.push(photoMsg.key.id);
  }

  const text = photoMsg
    ? `💳 *KONFIRMASI PEMBAYARAN*\n🆔 Order : \`${orderId}\`\n💰 Nominal : *${rp(o.amount)}*\n\nCek foto bukti di atas, lalu tekan tombol.\n_Tombol tidak muncul? Balas pesan ini dengan *acc* atau *tolak alasan*_`
    : `${caption}\n\n⚠️ ${image ? 'Foto bukti gagal terkirim ke WhatsApp. Lihat buktinya di Telegram.' : 'File bukti tidak ditemukan di server.'}`;
  const quoted = photoMsg ? { quoted: photoMsg } : undefined;

  let btnMsg = null;
  try {
    btnMsg = await sock.sendMessage(jid, { text, footer: 'SCBIO Pembayaran Manual', interactiveButtons: ownerButtons(orderId) }, quoted);
  } catch (e) {
    console.error('[manualpay] kirim tombol gagal, fallback teks biasa:', e?.message || e);
    try { btnMsg = await sock.sendMessage(jid, { text }, quoted); }
    catch (e2) { console.error('[manualpay] kirim teks konfirmasi gagal:', e2?.message || e2); }
  }
  if (btnMsg?.key?.id) sentIds.push(btnMsg.key.id);
  return sentIds;
}

/** Teruskan bukti satu order ke WhatsApp owner. Return true kalau minimal satu nomor menerima. */
export async function notifyOwnerWA(orderId) {
  if (!pay || pay.status !== 'connected') return false;
  if (notifyLock.has(orderId)) return false;
  notifyLock.add(orderId);
  try {
    const o = D.getOrders()[orderId];
    if (!isManualOrder(o) || o.manual?.status !== 'waiting_confirm' || o.manual?.waNotifiedAt) return false;

    let image = null;
    try { if (o.manual.proofFile && fs.existsSync(o.manual.proofFile)) image = fs.readFileSync(o.manual.proofFile); } catch {}
    const caption = buildOwnerCaption(orderId, o);
    const ext = path.extname(o.manual.proofFile || '').replace('.', '').toLowerCase() || 'jpg';

    let delivered = 0;
    for (const n of ownerNumbers()) {
      try {
        const ids = await sendOrderRequest(pay.sock, toJid(n), image, caption, orderId, ext, o);
        ids.forEach(id => rememberSent(id, orderId, n));
        if (ids.length) delivered++;
      } catch (e) {
        console.error(`[manualpay] gagal kirim ke WA ${n}:`, e?.message || e);
      }
    }
    if (delivered > 0) {
      const cur = D.getOrders()[orderId];
      if (isManualOrder(cur)) {
        cur.manual = { ...cur.manual, waNotifiedAt: Date.now() };
        D.saveOrder(orderId, cur);
      }
    }
    return delivered > 0;
  } finally {
    notifyLock.delete(orderId);
  }
}

async function flushUnnotified() {
  for (const [id, o] of Object.entries(D.getOrders())) {
    if (isManualOrder(o) && o.manual?.status === 'waiting_confirm' && !o.manual?.tgNotifiedAt) await notifyOwnerTG(id).catch(() => {});
  }
  const list = Object.entries(D.getOrders())
    .filter(([, o]) => isManualOrder(o) && o.manual?.status === 'waiting_confirm' && !o.manual?.waNotifiedAt)
    .sort((a, b) => (a[1].manual.proofAt || 0) - (b[1].manual.proofAt || 0));

  if (pay?.status === 'connected') {
    for (const [id] of list) {
      await notifyOwnerWA(id).catch(() => {});
      await D.richDelay(800);
    }
    return;
  }
  // WA pembayaran putus & ada bukti nyangkut > 2 menit: kabari owner lewat Telegram (sekali per order)
  const now = Date.now();
  for (const [id, o] of list) {
    if (o.manual.tgWarnedAt || now - (o.manual.proofAt || now) < 120000) continue;
    try {
      await D.sendRichTelegramMessage(D.OWNER_ID,
        `<blockquote>⚠️ <b>WA PEMBAYARAN BELUM TERHUBUNG</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `Ada bukti transfer yang belum bisa diteruskan ke WhatsApp.\n🆔 <code>${D.esc(id)}</code>\n💰 ${D.rupiah(o.amount)}\n\n` +
        `Jalankan /paywa untuk menyambungkan. Bukti dikirim otomatis begitu WA tersambung.</blockquote>`,
        { parse_mode: 'HTML' });
    } catch {}
    const cur = D.getOrders()[id];
    if (isManualOrder(cur)) { cur.manual = { ...cur.manual, tgWarnedAt: now }; D.saveOrder(id, cur); }
  }
}

// ═════════════════════ FORWARD BUKTI TF SETELAH ACC ═════════════════════

const FORWARD_FILE = path.join('database', 'manualpay_forward.json');
const FORWARD_TARGETS_FILE = path.join('database', 'manualpay_targets.json');

const fwTargets = () => (Array.isArray(CFG.MANUALPAY_FORWARD_TARGETS) ? CFG.MANUALPAY_FORWARD_TARGETS : [])
  .map(x => String(x ?? '').trim()).filter(Boolean);
const fwStatusOn = () => CFG.MANUALPAY_FORWARD_STATUS === true;
const fwViewers = () => [...new Set([
  ...ownerNumbers(),
  ...(Array.isArray(CFG.MANUALPAY_STATUS_VIEWERS) ? CFG.MANUALPAY_STATUS_VIEWERS : []).map(normNum),
].filter(Boolean))];
const fwEnabled = () => fwTargets().length > 0 || fwStatusOn();

const FORWARD_STYLES = {
  1: `╭─〔 ✅ *TRANSAKSI BERHASIL* 〕\n│ Produk  : *{produk}*\n│ Durasi  : {durasi}\n│ Nominal : *{nominal}*\n│ Order   : {order}\n│ Buyer   : {buyer}\n│ Waktu   : {tanggal}, {jam} WIB\n╰──────────────────\nTerima kasih sudah order ✨\n_{brand}_ mau juga? t.me/FixRedSupbot`,
  2: `✦ *TRANSAKSI BERHASIL* ✦\n\n{produk} ({durasi})\nNominal {nominal}\nBuyer {buyer}\n{tanggal}, {jam} WIB\n\nTerima kasih sudah order\n_{brand}_`,
  3: `*Transaksi berhasil*\n{produk}, {nominal}\nOrder {order}\n{tanggal} {jam} WIB\n{brand}`,
};

// Nama buyer disamarkan: dua huruf depan lalu bintang
function maskBuyer(o) {
  const base = String(o.firstName || o.username || o.userId || '-').replace(/\s+/g, ' ').trim();
  if (base.length <= 2) return `${base.slice(0, 1)}***`;
  return `${base.slice(0, 2)}${'*'.repeat(Math.min(5, base.length - 2))}`;
}

export function buildForwardCaption(info) {
  const when = new Date(info.approvedAt || Date.now());
  const tz = { timeZone: 'Asia/Jakarta' };
  const vars = {
    produk: info.productLabel || '-', durasi: info.duration || '-', nominal: rp(info.amount), order: info.orderId,
    buyer: maskBuyer(info),
    tanggal: when.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', ...tz }),
    jam: when.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, ...tz }).replace(':', '.'),
    brand: String(CFG.MANUALPAY_FORWARD_BRAND ?? ''),
  };
  const custom = String(CFG.MANUALPAY_FORWARD_CAPTION || '').trim();
  const tpl = custom || FORWARD_STYLES[Number(CFG.MANUALPAY_FORWARD_STYLE)] || FORWARD_STYLES[1];
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\n{3,}/g, '\n\n').trim();
}

// ID atau link jadi JID. Link grup dan saluran dicari lewat WhatsApp, hasilnya disimpan supaya tidak dicari terus.
async function resolveForwardTarget(sock, raw) {
  const cache = readJson(FORWARD_TARGETS_FILE, {});
  if (cache[raw]?.jid) return cache[raw].jid;
  let jid = null, label = '';
  const t = String(raw).trim();
  let m;
  if ((m = t.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/i))) {
    const code = m[1];
    const info = await withTimeout(sock.groupGetInviteInfo(code), 20000);
    jid = info?.id; label = info?.subject || '';
    if (!jid) throw new Error('link grup tidak valid atau sudah kedaluwarsa');
    try { await withTimeout(sock.groupMetadata(jid), 15000); }            // sudah jadi anggota?
    catch { const joined = await withTimeout(sock.groupAcceptInvite(code), 20000); jid = joined || jid; }
  } else if ((m = t.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i))) {
    const meta = await withTimeout(sock.newsletterMetadata('invite', m[1]), 20000);
    jid = meta?.id; label = meta?.name || meta?.thread_metadata?.name?.text || '';
    if (!jid) throw new Error('link saluran tidak valid');
  } else if (/@(g\.us|newsletter|s\.whatsapp\.net|lid)$/i.test(t)) {
    jid = t;
  } else if (/^\+?[\d\s-]{8,}$/.test(t)) {
    jid = toJid(normNum(t));
  } else {
    throw new Error('format tidak dikenali (pakai ID @g.us / @newsletter, link grup, link saluran, atau nomor)');
  }
  cache[raw] = { jid, name: label, at: Date.now() };
  try { writeJson(FORWARD_TARGETS_FILE, cache); } catch {}
  return jid;
}


const libLabel = () => (baileysLib ? `${baileysLib.name}@${baileysLib.version}${baileysLib.realName ? ` (${baileysLib.realName})` : ''}${baileysLib.sakata ? ' (fork Sakata)' : ''}` : 'belum dimuat');

/** Cek apakah nomor bot WA benar-benar OWNER/ADMIN saluran. Kirim ke saluran tanpa hak admin sering "sukses" palsu. */
async function channelRoleNote(sock, jid) {
  if (!jid.endsWith('@newsletter')) return '';
  try {
    const meta = await withTimeout(sock.newsletterMetadata('jid', jid), 15000);
    const role = String(meta?.viewer_metadata?.role ?? meta?.viewerMetadata?.role ?? meta?.role ?? '').toUpperCase();
    const name = meta?.name || meta?.thread_metadata?.name?.text || '';
    if (!role) return ` | role nomor bot tidak terbaca${name ? ` (${name})` : ''}`;
    if (role === 'OWNER' || role === 'ADMIN') return ` | role: ${role}${name ? ` (${name})` : ''}`;
    return ` | PERINGATAN role nomor bot = ${role}, bukan ADMIN/OWNER saluran WA, pesan tidak akan muncul. Jadikan nomor bot admin saluran (bukan admin bot Telegram)`;
  } catch (e) {
    const msg = String(e?.message || e);
    const bad = /JSON|Unexpected token/i.test(msg);
    return ` | gagal baca info saluran: ${msg.slice(0, 60)}${bad ? ` | fungsi baca info saluran di library ${libLabel()} tidak jalan, role admin tidak bisa dicek otomatis, cek manual di WA` : ''}`;
  }
}

const readForwardState = () => { const d = readJson(FORWARD_FILE, {}); return { queue: Array.isArray(d.queue) ? d.queue : [], done: d.done && typeof d.done === 'object' ? d.done : {} }; };
function writeForwardState(st) {
  const keys = Object.keys(st.done);
  if (keys.length > 500) keys.sort((a, b) => st.done[a] - st.done[b]).slice(0, keys.length - 500).forEach(k => delete st.done[k]);
  writeJson(FORWARD_FILE, st);
}

/** Antre bukti order yang baru di ACC untuk diteruskan. Aman dipanggil berulang untuk order yang sama. */
export function queueForward(orderId, order) {
  if (!fwEnabled()) return false;
  const st = readForwardState();
  if (st.done[orderId] || st.queue.some(q => q.orderId === orderId)) return false;
  st.queue.push({
    orderId, productLabel: order.productLabel, duration: order.duration, amount: order.amount,
    userId: order.userId, username: order.username || null, firstName: order.firstName || null,
    proofFile: order.manual?.proofFile || null, approvedAt: Date.now(), tries: 0,
  });
  writeForwardState(st);
  return true;
}

let forwardBusy = false;
export async function flushForwards() {
  if (forwardBusy || !pay || pay.status !== 'connected' || !fwEnabled()) return;
  forwardBusy = true;
  try {
    for (;;) {
      const st = readForwardState();
      const item = st.queue[0];
      if (!item) break;
      if (Date.now() - item.approvedAt > 24 * 3600 * 1000) { st.queue.shift(); writeForwardState(st); continue; }
      const report = await forwardOne(item);
      const st2 = readForwardState();
      st2.queue = st2.queue.filter(q => q.orderId !== item.orderId);
      st2.done[item.orderId] = Date.now();
      writeForwardState(st2);
      if (report.failed.length) {
        const lines = report.failed.map(f => `> ${f.where}: ${f.error}`).join('\n');
        await tellOwnersWA(`⚠️ *Forward bukti order ${item.orderId} sebagian gagal*\n\nBerhasil: ${report.ok.length}\nGagal: ${report.failed.length}\n${lines}\n\nCek pengaturan di config.js atau jalankan /paywa forward di Telegram.`).catch(() => {});
      } else {
        console.log(`[manualpay] bukti order ${item.orderId} diteruskan ke ${report.ok.join(', ')}`);
      }
    }
  } finally { forwardBusy = false; }
}

async function forwardOne(item) {
  const sock = pay.sock;
  const report = { ok: [], failed: [] };
  let image = null;
  try { if (item.proofFile && fs.existsSync(item.proofFile)) image = fs.readFileSync(item.proofFile); } catch {}
  if (!image) { report.failed.push({ where: 'semua tujuan', error: 'file bukti TF tidak ditemukan di server' }); return report; }
  const caption = buildForwardCaption(item);

  for (const raw of fwTargets()) {
    try {
      const jid = await resolveForwardTarget(sock, raw);
      const sent = await withTimeout(sock.sendMessage(jid, { image, caption, __keepStyle: true }), 45000);
      if (!sent?.key?.id) console.warn(`[manualpay] forward ke ${jid}: library tidak mengembalikan ID pesan (${libLabel()}), belum tentu masuk`);
      else console.log(`[manualpay] forward ke ${jid} terkirim, id=${sent.key.id} (${libLabel()})`);
      report.ok.push(raw.length > 28 ? `${raw.slice(0, 25)}...` : raw);
    } catch (e) {
      report.failed.push({ where: raw.length > 40 ? `${raw.slice(0, 37)}...` : raw, error: String(e?.message || e).slice(0, 100) });
    }
    await new Promise(r => setTimeout(r, 1200));
  }
  if (fwStatusOn()) {
    try {
      const jids = fwViewers().map(toJid);
      await withTimeout(sock.sendMessage('status@broadcast', { image, caption, __keepStyle: true }, { statusJidList: jids }), 45000);
      report.ok.push(`Status (${jids.length} penonton)`);
    } catch (e) {
      report.failed.push({ where: 'Status', error: String(e?.message || e).slice(0, 100) });
    }
  }
  return report;
}

async function tellOwnersWA(text) {
  if (!pay || pay.status !== 'connected') return;
  for (const n of ownerNumbers()) { try { await pay.sock.sendMessage(toJid(n), { text }); } catch {} }
}

/** Untuk /paywa forward: cek tiap tujuan tanpa memposting apa pun. */
async function checkForwardTargets() {
  const lines = [];
  if (!pay || pay.status !== 'connected') return ['WA pembayaran belum tersambung. Ketik /paywa dulu.'];
  const targets = fwTargets();
  if (!targets.length) lines.push('Tujuan: belum ada (isi MANUALPAY_FORWARD_TARGETS di config.js)');
  for (const raw of targets) {
    try { const jid = await resolveForwardTarget(pay.sock, raw); lines.push(`OK ${jid.endsWith('@newsletter') ? 'saluran' : jid.endsWith('@g.us') ? 'grup' : 'nomor'}: ${jid}${await channelRoleNote(pay.sock, jid)}`); }
    catch (e) { lines.push(`GAGAL ${raw.length > 40 ? raw.slice(0, 37) + '...' : raw}: ${String(e?.message || e).slice(0, 100)}`); }
  }
  lines.push(`Library: ${libLabel()}`);
  lines.push(`Status: ${fwStatusOn() ? `aktif, ${fwViewers().length} penonton` : 'nonaktif'}`);
  const st = readForwardState();
  lines.push(`Antrean forward: ${st.queue.length}`);
  return lines;
}

/** Untuk /paywa fwtes: kirim pesan uji ke semua tujuan (Status tidak ikut). */
async function sendForwardTest() {
  const out = [];
  if (!pay || pay.status !== 'connected') return ['WA pembayaran belum tersambung. Ketik /paywa dulu.'];
  const caption = buildForwardCaption({ orderId: 'TES-FORWARD', productLabel: 'Contoh Produk', duration: '1 Hari', amount: 15000, firstName: 'Contoh', approvedAt: Date.now() });
  for (const raw of fwTargets()) {
    try {
      const jid = await resolveForwardTarget(pay.sock, raw);
      // Gambar uji dibuat dari sharp supaya jalur kirim FOTO ikut teruji (teks saja tidak cukup).
      let testImg = null;
      try {
        const sharp = (await import('sharp')).default;
        testImg = await sharp({ create: { width: 480, height: 200, channels: 3, background: '#1d4ed8' } }).png().toBuffer();
      } catch {}
      const body = testImg
        ? { image: testImg, caption: `Tes forward bukti TF (abaikan)\n\n${caption}`, __keepStyle: true }
        : { text: `Tes forward bukti TF (abaikan)\n\n${caption}`, __keepStyle: true };
      const sent = await withTimeout(pay.sock.sendMessage(jid, body), 45000);
      const ack = sent?.key?.id ? `id=${sent.key.id}` : 'TANPA ID PESAN, belum tentu masuk';
      out.push(`OK terkirim${testImg ? ' (gambar)' : ' (teks, gambar uji gagal dibuat)'} [${ack}]: ${raw.length > 40 ? raw.slice(0, 37) + '...' : raw}${await channelRoleNote(pay.sock, jid)}`);
    } catch (e) { out.push(`GAGAL ${raw.length > 40 ? raw.slice(0, 37) + '...' : raw}: ${String(e?.message || e).slice(0, 100)}`); }
  }
  if (!out.length) out.push('Tidak ada tujuan di config.js');
  out.push(`Library: ${libLabel()}`);
  return out;
}

// ── baca pesan masuk dari owner ──
function unwrapMessage(message) {
  let m = message;
  for (let i = 0; i < 8 && m; i++) {
    const inner = m.ephemeralMessage?.message
      || m.viewOnceMessage?.message
      || m.viewOnceMessageV2?.message
      || m.viewOnceMessageV2Extension?.message
      || m.documentWithCaptionMessage?.message
      || m.deviceSentMessage?.message
      || m.editedMessage?.message?.protocolMessage?.editedMessage;
    if (!inner || inner === m) break;
    m = inner;
  }
  return m;
}

function quotedTextOf(q) {
  if (!q) return '';
  const m = unwrapMessage(q);
  return m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption
    || m?.videoMessage?.caption || m?.documentMessage?.caption
    || m?.documentWithCaptionMessage?.message?.imageMessage?.caption
    || m?.interactiveMessage?.body?.text || m?.buttonsMessage?.contentText || '';
}

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { return null; }
}

function parseButtonPayload(raw) {
  let value = parseJsonObject(raw);
  for (let i = 0; i < 3 && value; i++) {
    if (typeof value.id === 'string' && value.id) return value.id;
    if (typeof value.selectedId === 'string' && value.selectedId) return value.selectedId;
    if (typeof value.button_id === 'string' && value.button_id) return value.button_id;
    const nested = value.response_json ?? value.responseJson ?? value.paramsJson ?? value.params_json;
    if (!nested) break;
    value = parseJsonObject(nested);
  }
  return null;
}

function parseIncoming(m) {
  let buttonId = null, text = '', ctxInfo = null;
  const interactive = m.interactiveResponseMessage || m.nativeFlowResponseMessage;
  if (interactive) {
    const native = interactive.nativeFlowResponseMessage || interactive;
    buttonId = parseButtonPayload(native.paramsJson ?? native.params_json ?? native.response_json)
      || parseButtonPayload(interactive.paramsJson ?? interactive.response_json);
    ctxInfo = interactive.contextInfo || native.contextInfo || m.messageContextInfo?.messageContextInfo;
  } else if (m.buttonsResponseMessage) {
    buttonId = m.buttonsResponseMessage.selectedButtonId || null;
    text = m.buttonsResponseMessage.selectedDisplayText || '';
    ctxInfo = m.buttonsResponseMessage.contextInfo;
  } else if (m.templateButtonReplyMessage) {
    buttonId = m.templateButtonReplyMessage.selectedId || null;
    text = m.templateButtonReplyMessage.selectedDisplayText || '';
    ctxInfo = m.templateButtonReplyMessage.contextInfo;
  } else if (m.listResponseMessage) {
    buttonId = m.listResponseMessage.singleSelectReply?.selectedRowId || null;
    text = m.listResponseMessage.title || '';
    ctxInfo = m.listResponseMessage.contextInfo;
  } else {
    text = m.conversation || m.extendedTextMessage?.text || '';
    ctxInfo = m.extendedTextMessage?.contextInfo;
  }
  return {
    buttonId,
    text: String(text || '').trim(),
    stanzaId: ctxInfo?.stanzaId || null,
    quotedText: quotedTextOf(ctxInfo?.quotedMessage),
  };
}

function waList() {
  const orders = Object.entries(D.getOrders()).filter(([, o]) => isManualOrder(o));
  if (!orders.length) return '✅ Tidak ada order manual yang menunggu.';
  const waiting = orders.filter(([, o]) => o.manual?.status === 'waiting_confirm');
  const unpaid = orders.filter(([, o]) => o.manual?.status !== 'waiting_confirm');
  let t = `💳 *ORDER MANUAL TERBUKA*\n\n`;
  if (waiting.length) {
    t += `🧾 *Menunggu ACC (${waiting.length})*\n`;
    for (const [id, o] of waiting.slice(0, 15)) {
      t += `> \`${id}\`\n   👤 ${o.username ? '@' + o.username : o.userId}\n   📦 ${o.productLabel}\n   💰 ${rp(o.amount)}\n${o.manual?.dupOf ? `   ⚠️ bukti sama dengan ${o.manual.dupOf}\n` : ''}`;
    }
    t += `\n`;
  }
  if (unpaid.length) {
    t += `⏳ *Belum kirim bukti (${unpaid.length})*\n`;
    for (const [id, o] of unpaid.slice(0, 10)) t += `> \`${id}\` ${rp(o.amount)}\n`;
    t += `\n`;
  }
  t += `Ketik *acc ORDERID* atau *tolak ORDERID alasan*`;
  return t;
}

// ───────────────────────── Fitur tambahan WhatsApp owner (menu, ping, status, stat, riwayat, cek, fwcek, fwtes) ─────────────────────────
const WA_BOOT_AT = Date.now();
const wibDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
const wibTime = (ms) => new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const durLabel = (sec) => { sec = Math.floor(sec); const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60); return `${d ? d + 'h ' : ''}${h}j ${m}m`; };

function waMenu() {
  return `📋 *MENU OWNER WA*\n\n` +
    `*💳 Pembayaran*\n> *list* : order yang menunggu\n> *acc ORDERID* / *tolak ORDERID alasan*\n> *accsemua* : ACC semua yang menunggu (minta konfirmasi)\n> *bukti ORDERID* : kirim ulang foto bukti\n> *cek ORDERID* : detail order\n> *cari kata* : cari order/user/produk\n\n` +
    `*📊 Laporan*\n> *stat* [hari|7|30|semua] : ringkasan\n> *grafik* [7|14|30] : grafik pemasukan\n> *riwayat* [jumlah] : transaksi terakhir\n> *top* [jumlah] : pembeli terbanyak\n> *laporan on|off|sekarang* : laporan otomatis 21.00 WIB\n\n` +
    `*⚙️ Sistem*\n> *ping* / *status*\n> *backup* : kirim zip database\n> *fwcek* / *fwtes* : cek dan tes forward\n> *fwulang ORDERID* : kirim ulang forward bukti\n> *tes* : tes koneksi\n\n` +
    `Bisa juga lewat tombol ACC/TOLAK pada pesan bukti.`;
}

function waStatus() {
  const mem = process.memoryUsage();
  const orders = Object.values(D.getOrders()).filter(isManualOrder);
  const waiting = orders.filter(o => o.manual?.status === 'waiting_confirm').length;
  const st = readForwardState();
  return `🤖 *STATUS BOT WA*\n\n` +
    `> Nomor bot: +${botNumber() || '-'}\n> Koneksi: ${pay?.status || 'mati'}\n> Library: ${libLabel()}\n` +
    `> Uptime: ${durLabel((Date.now() - WA_BOOT_AT) / 1000)}\n> RAM: ${(mem.rss / 1048576).toFixed(0)} MB\n` +
    `> Order menunggu ACC: ${waiting}\n> Forward: ${fwTargets().length} tujuan, antrean ${st.queue.length}, Status WA ${fwStatusOn() ? 'aktif' : 'nonaktif'}`;
}

function waStats(arg = 'hari') {
  const all = D.getHistoryEntries();
  const a = String(arg || 'hari').toLowerCase();
  const days = a === 'semua' || a === 'all' ? 0 : (a === 'hari' || a === 'today' || a === 'hari ini') ? 1 : (parseInt(a, 10) || 1);
  const today = wibDay(Date.now());
  const since = Date.now() - days * 86400000;
  const list = all.filter(x => {
    const t = x.approvedAt || x.updatedAt || x.createdAt || 0;
    if (!days) return true;
    return days === 1 ? wibDay(t) === today : t >= since;
  });
  const paid = list.filter(x => x.status === 'PAID');
  const rev = paid.reduce((n, x) => n + Number(x.amount || 0), 0);
  const cnt = (st) => list.filter(x => x.status === st).length;
  const byProduct = {};
  for (const x of paid) { const k = x.productLabel || '-'; byProduct[k] = (byProduct[k] || 0) + 1; }
  const top = Object.entries(byProduct).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `> ${k}: ${v}x`).join('\n') || '> -';
  const label = !days ? 'Semua waktu' : days === 1 ? 'Hari ini' : `${days} hari terakhir`;
  return `📊 *STATISTIK (${label})*\n\n> Berhasil: ${paid.length}\n> Ditolak: ${cnt('REJECTED')}\n> Kedaluwarsa: ${cnt('EXPIRED')}\n> Dibatalkan: ${cnt('CANCELLED')}\n💰 Pemasukan: *${rp(rev)}*\n\n*Produk terlaris*\n${top}`;
}

function waRiwayat(n) {
  const k = Math.max(1, Math.min(20, parseInt(n, 10) || 5));
  const list = [...D.getHistoryEntries()].sort((x, y) => (y.updatedAt || y.createdAt || 0) - (x.updatedAt || x.createdAt || 0)).slice(0, k);
  if (!list.length) return 'Belum ada riwayat transaksi.';
  return `🧾 *${list.length} TRANSAKSI TERAKHIR*\n\n` + list.map(x =>
    `> \`${x.orderId}\` ${x.status || '-'}\n   ${x.productLabel || '-'} · ${rp(x.amount)}\n   ${x.username ? '@' + x.username : x.userId || '-'} · ${wibTime(x.updatedAt || x.createdAt || Date.now())}`).join('\n');
}

function waCekOrder(rest) {
  const idm = String(rest || '').match(ORDER_ID_RE);
  if (!idm) return 'ℹ️ Format: *cek ORDERID*';
  const id = idm[0].toUpperCase();
  const o = D.getOrders()[id];
  const h = D.getHistoryEntries().find(x => String(x?.orderId || '').toUpperCase() === id);
  const src = o || h;
  if (!src) return `❌ Order \`${id}\` tidak ditemukan.`;
  const status = o ? (o.manual?.status || o.status || 'PENDING') : (h.status || '-');
  return `🔎 *DETAIL ORDER*\n\n> ID: \`${id}\`\n> Status: ${status}\n> Produk: ${src.productLabel || '-'}\n> Nominal: ${rp(src.amount)}\n` +
    `> Buyer: ${src.username ? '@' + src.username : src.userId || '-'}\n> Dibuat: ${wibTime(src.createdAt || Date.now())}` +
    (h?.approvedBy ? `\n> Di-ACC oleh: ${h.approvedBy}` : '') + (h?.rejectReason ? `\n> Alasan tolak: ${h.rejectReason}` : '');
}

const WA_PREF_FILE = path.join('database', 'manualpay_wa_pref.json');
const waPref = () => ({ autoLaporan: false, lastLaporan: '', ...readJson(WA_PREF_FILE, {}) });
const saveWaPref = (patch) => writeJson(WA_PREF_FILE, { ...waPref(), ...patch });

function findProofFile(id) {
  try {
    const f = fs.readdirSync(MANUALPAY.PROOF_DIR).find(x => x.toUpperCase().startsWith(`${id}.`));
    return f ? path.join(MANUALPAY.PROOF_DIR, f) : null;
  } catch { return null; }
}

const histTime = (x) => x.approvedAt || x.updatedAt || x.createdAt || 0;
const buyerName = (x) => (x.username ? '@' + x.username : String(x.userId || '-'));

function dailyRevenue(n) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) days.push({ key: wibDay(Date.now() - i * 86400000), total: 0, count: 0 });
  for (const x of D.getHistoryEntries()) {
    if (x.status !== 'PAID') continue;
    const d = days.find(v => v.key === wibDay(histTime(x)));
    if (d) { d.total += Number(x.amount || 0); d.count++; }
  }
  return days;
}

/** Grafik batang pemasukan harian (tanpa teks di gambar supaya aman di server tanpa font; angka ada di caption). */
async function revenueChartPng(days) {
  const sharp = (await import('sharp')).default;
  const W = 900, H = 420, L = 40, R = 40, T = 40, B = 40;
  const max = Math.max(1, ...days.map(d => d.total));
  const bw = (W - L - R) / days.length;
  let g = '';
  for (let i = 0; i <= 4; i++) { const y = T + ((H - T - B) * i) / 4; g += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="#1e293b" stroke-width="1"/>`; }
  days.forEach((d, i) => {
    const h = Math.max(3, ((H - T - B) * d.total) / max);
    const x = L + i * bw + bw * 0.15, w = bw * 0.7, y = H - B - h;
    const color = i === days.length - 1 ? '#22c55e' : d.total ? '#3b82f6' : '#334155';
    g += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${color}"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" rx="18" fill="#0f172a"/>${g}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function buildBackupZip() {
  const { default: archiver } = await import('archiver');
  return new Promise((resolve, reject) => {
    const chunks = [];
    const ar = archiver('zip', { zlib: { level: 9 } });
    ar.on('data', c => chunks.push(c));
    ar.on('end', () => resolve(Buffer.concat(chunks)));
    ar.on('error', reject);
    for (const f of fs.readdirSync('database')) if (f.endsWith('.json')) ar.file(path.join('database', f), { name: `database/${f}` });
    ar.finalize();
  });
}

function waTop(n) {
  const k = Math.max(1, Math.min(15, parseInt(n, 10) || 5));
  const m = new Map();
  for (const x of D.getHistoryEntries()) {
    if (x.status !== 'PAID') continue;
    const key = buyerName(x), cur = m.get(key) || { n: 0, sum: 0 };
    cur.n++; cur.sum += Number(x.amount || 0); m.set(key, cur);
  }
  const rows = [...m.entries()].sort((a, b) => b[1].sum - a[1].sum).slice(0, k);
  if (!rows.length) return 'Belum ada transaksi berhasil.';
  return `🏆 *TOP ${rows.length} PEMBELI*\n\n` + rows.map(([name, v], i) => `${i + 1}. ${name}\n   ${v.n}x beli · ${rp(v.sum)}`).join('\n');
}

function waCari(q) {
  const kw = String(q || '').trim().toLowerCase();
  if (!kw) return 'ℹ️ Format: *cari kata* (ID order, username, user ID, atau nama produk)';
  const hits = D.getHistoryEntries().filter(x => `${x.orderId} ${x.username || ''} ${x.userId || ''} ${x.productLabel || ''}`.toLowerCase().includes(kw))
    .sort((a, b) => histTime(b) - histTime(a)).slice(0, 10);
  if (!hits.length) return `Tidak ada hasil untuk "${q}".`;
  return `🔍 *HASIL "${q}"* (${hits.length})\n\n` + hits.map(x => `> \`${x.orderId}\` ${x.status || '-'}\n   ${x.productLabel || '-'} · ${rp(x.amount)} · ${buyerName(x)}`).join('\n');
}

let waSchedulerTimer = null;
/** Laporan harian otomatis ke WA owner jam 21.00 WIB (kalau diaktifkan dengan "laporan on"). */
function startWaScheduler() {
  if (waSchedulerTimer) return;
  waSchedulerTimer = setInterval(async () => {
    try {
      const pref = waPref();
      if (!pref.autoLaporan || !pay || pay.status !== 'connected') return;
      const hm = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
      const today = wibDay(Date.now());
      if (hm < '21:00' || pref.lastLaporan === today) return;
      saveWaPref({ lastLaporan: today });
      for (const n of ownerNumbers()) await pay.sock.sendMessage(toJid(n), { text: `🌙 *LAPORAN HARIAN*\n\n${waStats('hari')}` });
    } catch (e) { console.error('[manualpay] laporan otomatis gagal:', e?.message || e); }
  }, 60000);
  waSchedulerTimer.unref?.();
}

/** Return true kalau perintah dikenali dan sudah dibalas. ctx = { sock, chat, msg, by, sendOptions } */
async function waExtraCommand(kw, rest, say, ctx = {}) {
  const idOf = (r) => (String(r || '').match(ORDER_ID_RE)?.[0] || '').toUpperCase();
  switch (kw) {
    case 'menu': case 'help': case 'bantuan': await say(waMenu()); return true;
    case 'ping': { const t0 = Date.now(); await say(`🏓 Pong! Bot aktif ${durLabel((Date.now() - WA_BOOT_AT) / 1000)} (${Date.now() - t0} ms)`); return true; }
    case 'status': await say(waStatus()); return true;
    case 'stat': case 'statistik': await say(waStats(rest)); return true;
    case 'riwayat': case 'history': await say(waRiwayat(rest)); return true;
    case 'cek': await say(waCekOrder(rest)); return true;
    case 'cari': await say(waCari(rest)); return true;
    case 'top': await say(waTop(rest)); return true;
    case 'fwcek': await say('⏳ Mengecek tujuan forward...'); await say((await checkForwardTargets()).join('\n')); return true;
    case 'fwtes': await say('⏳ Mengirim tes ke tujuan forward...'); await say('*TES FORWARD*\n' + (await sendForwardTest()).join('\n')); return true;

    case 'bukti': {
      const id = idOf(rest);
      if (!id) { await say('ℹ️ Format: *bukti ORDERID*'); return true; }
      const file = findProofFile(id);
      if (!file) { await say(`❌ Bukti \`${id}\` tidak ditemukan (bukti dihapus otomatis setelah ${MANUALPAY.PROOF_KEEP_DAYS} hari).`); return true; }
      await ctx.sock.sendMessage(ctx.chat, { image: fs.readFileSync(file), caption: `🧾 Bukti transfer \`${id}\`` }, ctx.sendOptions);
      return true;
    }

    case 'grafik': case 'chart': {
      const n = Math.max(3, Math.min(30, parseInt(rest, 10) || 7));
      const days = dailyRevenue(n);
      const total = days.reduce((a, d) => a + d.total, 0);
      const lines = days.map(d => `${d.key.slice(5)}  ${rp(d.total)} (${d.count}x)`).join('\n');
      const caption = `📈 *PEMASUKAN ${n} HARI*\n\n${lines}\n\n💰 Total: *${rp(total)}*`;
      try {
        const png = await revenueChartPng(days);
        await ctx.sock.sendMessage(ctx.chat, { image: png, caption }, ctx.sendOptions);
      } catch (e) { console.error('[manualpay] grafik gagal:', e?.message || e); await say(caption); }
      return true;
    }

    case 'backup': {
      await say('⏳ Menyiapkan backup database...');
      const buf = await buildBackupZip();
      if (buf.length > 90 * 1024 * 1024) { await say('❌ Backup terlalu besar untuk dikirim lewat WhatsApp.'); return true; }
      const stamp = wibDay(Date.now());
      await ctx.sock.sendMessage(ctx.chat, { document: buf, fileName: `backup-database-${stamp}.zip`, mimetype: 'application/zip', caption: `💾 Backup database ${stamp} (${(buf.length / 1048576).toFixed(2)} MB)` }, ctx.sendOptions);
      return true;
    }

    case 'laporan': {
      const a = String(rest || '').trim().toLowerCase();
      if (a === 'on' || a === 'aktif') { saveWaPref({ autoLaporan: true }); await say('✅ Laporan harian otomatis *aktif*. Dikirim tiap hari sekitar 21.00 WIB.'); }
      else if (a === 'off' || a === 'mati') { saveWaPref({ autoLaporan: false }); await say('✅ Laporan harian otomatis *dimatikan*.'); }
      else if (a === 'sekarang' || a === 'now') await say(`🌙 *LAPORAN*\n\n${waStats('hari')}`);
      else await say(`ℹ️ Laporan otomatis: *${waPref().autoLaporan ? 'aktif' : 'nonaktif'}*\nPakai: *laporan on*, *laporan off*, atau *laporan sekarang*`);
      return true;
    }

    case 'accsemua': {
      const waiting = Object.entries(D.getOrders()).filter(([, o]) => isManualOrder(o) && o.manual?.status === 'waiting_confirm').map(([id]) => id);
      if (!waiting.length) { await say('✅ Tidak ada order yang menunggu ACC.'); return true; }
      if (!/^(ya|yes|konfirmasi)$/i.test(String(rest || '').trim())) {
        await say(`⚠️ *${waiting.length} order* menunggu ACC:\n${waiting.slice(0, 15).map(id => `> \`${id}\``).join('\n')}\n\nPeriksa buktinya dulu (*bukti ORDERID*). Kalau yakin semua valid, ketik *accsemua ya*.`);
        return true;
      }
      let ok = 0; const fail = [];
      for (const id of waiting) {
        try { const r = await manualApprove(id, ctx.by || 'WA:owner'); if (r.ok) ok++; else fail.push(`${id} (${r.error || '?'})`); }
        catch (e) { fail.push(`${id} (error)`); }
        await new Promise(r => setTimeout(r, 800));
      }
      await say(`✅ ACC massal selesai: *${ok}* berhasil${fail.length ? `, ${fail.length} gagal:\n${fail.map(f => `> ${f}`).join('\n')}` : ''}`);
      return true;
    }

    case 'fwulang': {
      const id = idOf(rest);
      if (!id) { await say('ℹ️ Format: *fwulang ORDERID*'); return true; }
      if (!fwEnabled()) { await say('ℹ️ Forward belum aktif (isi MANUALPAY_FORWARD_TARGETS di config.js).'); return true; }
      const live = D.getOrders()[id];
      const h = D.getHistoryEntries().find(x => String(x?.orderId || '').toUpperCase() === id);
      const src = live || h;
      if (!src) { await say(`❌ Order \`${id}\` tidak ditemukan.`); return true; }
      if (h && h.status !== 'PAID') { await say(`⚠️ Order \`${id}\` berstatus ${h.status}, hanya order PAID yang bisa di-forward.`); return true; }
      const st = readForwardState(); delete st.done[id]; st.queue = st.queue.filter(q => q.orderId !== id); writeForwardState(st);
      queueForward(id, { ...src, manual: { proofFile: live?.manual?.proofFile || findProofFile(id) } });
      await flushForwards();
      await say(`📤 Forward ulang \`${id}\` diproses. Cek tujuan atau ketik *fwcek* untuk antrean.`);
      return true;
    }
    default: return false;
  }
}

async function onWaMessage(sock, msg, upsertType = 'unknown') {
  if (msg?.key?.id && stubPending.has(msg.key.id) && msg.message) {
    // retry dari WA berhasil: pesan yang tadinya gagal sekarang terbaca, batalkan notice
    clearTimeout(stubPending.get(msg.key.id));
    stubPending.delete(msg.key.id);
  }
  if (msg?.key?.fromMe) {
    if (msg.message) console.log(`[manualpay] echo pesan sendiri diabaikan: type=${upsertType}`);
    return;
  }
  if (!msg?.message) {
    console.log(`[manualpay] item upsert diabaikan: reason=message_payload_missing, type=${upsertType}, stubType=${msg?.messageStubType ?? '-'}`);
    if (msg?.messageStubType === STUB_CIPHERTEXT) await handleUndecryptable(sock, msg, upsertType);
    return;
  }
  const remoteJid = msg.key?.remoteJid;
  if (!remoteJid || ['@g.us', '@broadcast', '@newsletter'].some(s => remoteJid.endsWith(s))) return;

  // Jangan jalankan command lama yang ikut terbawa saat sync/history append.
  let timestampMs = 0;
  try {
    const ts = msg.messageTimestamp;
    timestampMs = typeof ts?.toNumber === 'function' ? ts.toNumber() * 1000 : Number(ts || 0) * 1000;
  } catch {}
  // Hanya untuk 'append' (sync/history). Pesan 'notify' selalu diproses, supaya jam server yang meleset
  // atau pesan yang menumpuk saat bot offline tidak membuat tombol ACC owner dibuang diam-diam.
  if (upsertType === 'append' && timestampMs > 0 && Date.now() - timestampMs > 5 * 60 * 1000) {
    console.log(`[manualpay] pesan lama diabaikan; type=${upsertType}`);
    return;
  }

  // Deduplicate per message ID with a short TTL, as the reference SC does.
  const messageId = msg.key?.id;
  const now = Date.now();
  for (const [id, at] of seenMsg) if (now - at > 30000) seenMsg.delete(id);
  if (messageId && seenMsg.has(messageId)) {
    console.log(`[manualpay] duplikat event diabaikan; type=${upsertType}`);
    return;
  }
  if (messageId) {
    seenMsg.set(messageId, now);
    if (seenMsg.size > 1000) seenMsg.delete(seenMsg.keys().next().value);
  }

  // Centang biru seperti autoread di sc_mornye: semua DM masuk ditandai terbaca SEBELUM cek owner,
  // jadi tetap biru walau identitas pengirim (LID) belum bisa di-resolve ke nomor HP.
  if (CFG.MANUALPAY_AUTOREAD !== false) {
    try { await sock.readMessages([msg.key]); } catch {}
  }

  const m = unwrapMessage(msg.message);
  if (!m) return;
  const { buttonId, text, stanzaId, quotedText } = parseIncoming(m);
  const msgKeys = Object.keys(m).filter(k => !['messageContextInfo', 'senderKeyDistributionMessage'].includes(k));
  if (!buttonId && !text) {
    console.log(`[manualpay] pesan masuk belum dikenali; type=${upsertType}, messageType=${msgKeys.slice(0, 8).join(',') || 'empty'}`);
    return;
  }

  // Ambil semua bentuk JID yang disediakan Baileys. Jangan perlakukan @lid sebagai nomor HP.
  const { rawJids, ids } = await collectJidInfo(sock, msg);

  const owners = ownerNumbers();
  let matchedOwner = [...ids].find(n => owners.includes(n)) || null;
  // Fallback LID: pesan @lid yang MEMBALAS pesan yang bot kirim sendiri ke nomor owner (ID pesan acak, tercatat
  // di msgmap beserta nomor tujuannya) terbukti dari owner. LID-nya disimpan supaya pesan berikutnya langsung dikenali.
  if (!matchedOwner && remoteJid.endsWith('@lid') && stanzaId) {
    const sentTo = sentToOf(stanzaId);
    if (sentTo && owners.includes(sentTo)) {
      matchedOwner = sentTo;
      rememberLidOwner(remoteJid, sentTo);
      console.log('[manualpay] LID owner dipelajari dari balasan pesan bot');
    }
  }
  const ownerMatch = Boolean(matchedOwner);
  const quotedOrderId = (quotedText.match(ORDER_ID_RE)?.[0] || '').toUpperCase() || null;
  const repliedOrderId = stanzaId ? sentOrderOf(stanzaId) : null;

  // Prefer the phone-number JID whenever Baileys supplies or can resolve one.
  // Keep the original LID only as a fallback for sending a diagnostic response.
  let chat = remoteJid;
  const phoneChat = rawJids.find(j => isDirectPhoneJid(j) && phoneNumberFromJid(j) === matchedOwner);
  if (phoneChat) chat = phoneChat;
  else if (remoteJid.endsWith('@lid')) {
    const resolvedChat = await resolveJidFromSocket(sock, remoteJid);
    if (isDirectPhoneJid(resolvedChat)) chat = resolvedChat;
  }

  if (!ownerMatch && !trustedChats.has(chat)) {
    // A quote alone is not proof of owner identity; never authorize an unknown sender just
    // because an order message was forwarded or replied to.
    console.warn(`[manualpay] pesan diabaikan: ownerMatch=false, replyMapMatch=${Boolean(repliedOrderId)}, quotedOrderPresent=${Boolean(quotedOrderId)}, lidPresent=${rawJids.some(j => j.endsWith('@lid'))}, remoteAltPresent=${Boolean(msg.key?.remoteJidAlt)}, type=${upsertType}`);
    return;
  }
  // Balas ke nomor HP owner kalau chat masih berupa LID (paling kompatibel di semua versi Baileys)
  if (ownerMatch && chat.endsWith('@lid') && matchedOwner) chat = toJid(matchedOwner);
  if (ownerMatch) trustedChats.add(chat);

  const by = `WA:${matchedOwner || [...ids][0] || 'owner'}`;
  const sendOptions = chat === remoteJid ? { quoted: msg } : undefined;
  const say = async (t) => {
    try { await sock.sendMessage(chat, { text: t }, sendOptions); }
    catch (e) { console.error('[manualpay] gagal mengirim respons ke owner:', e?.message || e); }
  };

  console.log(`[manualpay] perintah owner terdeteksi: type=${upsertType}, button=${Boolean(buttonId)}, textPresent=${Boolean(text)}, replyMapMatch=${Boolean(repliedOrderId)}, quotedOrderPresent=${Boolean(quotedOrderId)}`);

  // Tes koneksi (/paywa tes): tombol "Tes OK" atau balasan "tes"
  if (buttonId === 'mp_test' || (!buttonId && /^(tes|test)$/i.test(String(text || '').trim()))) {
    const t = testPending; testPending = null;
    if (t?.timer) clearTimeout(t.timer);
    await say('✅ *Pesan kamu terbaca bot.* WA pembayaran siap dipakai, bukti transfer berikutnya bisa di-ACC lewat tombol.');
    D.sendRichTelegramMessage(t?.chatId || D.OWNER_ID,
      `<blockquote>✅ <b>TES KONEKSI LULUS</b>\nBot WA <code>+${D.esc(botNumber())}</code> bisa menerima pesan dari owner.</blockquote>`,
      { parse_mode: 'HTML' }).catch(() => {});
    return;
  }

  if (!buttonId) {
    const ct = String(text || '').replace(/^[\s\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D]+/u, '').trim();
    const em = ct.match(/^[.!/#]?(menu|help|bantuan|ping|status|stat|statistik|riwayat|history|cek|cari|top|bukti|grafik|chart|backup|laporan|accsemua|fwulang|fwcek|fwtes)\b\s*([\s\S]*)$/i);
    if (em) {
      const react = (t) => sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {});
      react('⏳');
      try { sock.sendPresenceUpdate?.('composing', chat)?.catch?.(() => {}); } catch {}
      try {
        if (await waExtraCommand(em[1].toLowerCase(), em[2].trim(), say, { sock, chat, msg, by, sendOptions })) { react('✅'); return; }
      } catch (e) {
        console.error('[manualpay] command WA gagal:', e?.message || e);
        react('❌');
        return void say(`❌ Perintah gagal: ${String(e?.message || e).slice(0, 120)}`);
      }
    }
  }

  let action = null, orderId = null, reason = '';
  if (buttonId) {
    const mm = String(buttonId).match(/^mp_(acc|rej):([A-Za-z0-9]+)$/i);
    if (!mm) {
      console.warn(`[manualpay] tombol diterima tapi ID tidak cocok; idPrefix=${String(buttonId).slice(0, 7)}`);
      return;
    }
    action = mm[1].toLowerCase();
    orderId = mm[2].toUpperCase();
  } else {
    const commandText = String(text || '').replace(/^[\s\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D]+/u, '').trim();
    const mm = commandText.match(/^[.!/#]?(acc|terima|tolak|reject|list|listbayar|pending)\b\s*([\s\S]*)$/i);
    if (!mm) {
      console.log(`[manualpay] pesan owner bukan perintah ACC/TOLAK; messageType=${msgKeys.slice(0, 8).join(',')}`);
      return;
    }
    const kw = mm[1].toLowerCase();
    const rest = mm[2].trim();
    if (['list', 'listbayar', 'pending'].includes(kw)) return void say(waList());
    action = ['acc', 'terima'].includes(kw) ? 'acc' : 'rej';
    const idm = rest.match(ORDER_ID_RE);
    if (idm) { orderId = idm[0].toUpperCase(); reason = rest.replace(idm[0], '').trim(); }
    else {
      reason = rest;
      orderId = repliedOrderId || quotedOrderId || null;
    }
    if (!orderId) {
      console.warn(`[manualpay] perintah ${action} masuk tetapi order tidak terbaca; hasReply=${Boolean(stanzaId)}, replyMapMatch=${Boolean(repliedOrderId)}, quotedOrderPresent=${Boolean(quotedOrderId)}`);
      return void say(`ℹ️ Order tidak terbaca. Balas ulang langsung pesan bukti, atau ketik *acc ORDERID*.\nDaftar order: *list*`);
    }
  }

  try {
    if (action === 'acc') {
      const r = await manualApprove(orderId, by);
      if (r.ok) {
        return void say(
          `baik trimakasih.`);
      }
      if (r.error === 'already_processed') return void say(`⚠️ Order \`${orderId}\` sudah diproses sebelumnya (status: *${r.status || '-'}*).`);
      if (r.error === 'not_found') return void say(`❌ Order \`${orderId}\` tidak ditemukan.`);
      if (r.error === 'busy') return void say(`⏳ Order \`${orderId}\` lagi diproses, tunggu sebentar.`);
      return void say(`❌ Gagal ACC: ${r.error || 'tidak diketahui'}`);
    }
    const r = await manualReject(orderId, reason, by);
    if (r.ok) {
      return void say(
        `🚫 *PEMBAYARAN DITOLAK*\n\n> Order: \`${orderId}\`\n> Alasan: ${reason || 'Bukti transfer tidak valid'}\n\nBuyer sudah dikabari di Telegram.`);
    }
    if (r.error === 'already_processed') return void say(`⚠️ Order \`${orderId}\` sudah diproses sebelumnya (status: *${r.status || '-'}*).`);
    if (r.error === 'not_found') return void say(`❌ Order \`${orderId}\` tidak ditemukan.`);
    return void say(`❌ Gagal menolak: ${r.error || 'tidak diketahui'}`);
  } catch (e) {
    console.error('[manualpay] error proses aksi WA:', e?.message || e);
    await say('❌ Terjadi error saat memproses, coba lagi.');
  }
}

/** Pasang listener pesan masuk ke socket. Dipisah dari connectPayWA supaya bisa dites. */
export function attachPaySocket(sock) {
  if (!sock?.ev?.on || wiredSockets.has(sock)) return;
  wiredSockets.add(sock);
  startWaScheduler();
  try {
    sock.ev.on('contacts.upsert', (list) => { for (const c of list || []) learnContact(c); });
    sock.ev.on('contacts.update', (list) => { for (const c of list || []) learnContact(c); });
    sock.ev.on('chats.phoneNumberShare', (e) => learnContact({ lid: e?.lid, jid: e?.jid }));
    sock.ev.on('lid-mapping.update', (e) => learnContact({ lid: e?.lid, pn: e?.pn }));
  } catch {}
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type && !['notify', 'append'].includes(type)) {
      console.log(`[manualpay] messages.upsert dilewati: type=${type}`);
      return;
    }
    console.log(`[manualpay] messages.upsert diterima: type=${type || 'undefined'}, count=${messages?.length || 0}`);
    for (const msg of messages || []) {
      try { await onWaMessage(sock, msg, type || 'unknown'); }
      catch (e) { console.error('[manualpay] WA handler:', e?.message || e); }
    }
  });
}

/** Hanya untuk tes: anggap sock ini sebagai socket WA pembayaran yang sudah tersambung. */
export function _setPaySocketForTest(sock) {
  pay = { sock, status: 'connected', stopped: false };
  attachPaySocket(sock);
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t));
}

const sessionsRoot = () => path.join(process.cwd(), 'sessions');

/** Daftar folder sesi WA pembayaran selain nomor yang sedang dipakai */
function staleSessionDirs(keepNumber) {
  try {
    return fs.readdirSync(sessionsRoot()).filter(d => /^pay_\d+$/.test(d) && d !== `pay_${keepNumber}`);
  } catch { return []; }
}

function cleanStaleSessions(keepNumber) {
  for (const d of staleSessionDirs(keepNumber)) {
    try { fs.rmSync(path.join(sessionsRoot(), d), { recursive: true, force: true }); } catch {}
  }
}

/** Ganti nomor bot WA pembayaran: logout nomor lama (device terlepas dari WhatsApp), hapus sesinya, lalu pairing nomor baru. */
async function switchBotNumber(newNumber, chatId) {
  const oldNumber = botNumber();
  const oldDir = payWaSessionDir();
  if (pay) {
    const s = pay;
    s.stopped = true; // supaya handler "close" tidak menyambung ulang / kirim notif logout
    try { await withTimeout(s.sock.logout(), 8000); } catch {}
    try { s.sock.end(undefined); } catch {}
    pay = null;
  }
  try { fs.rmSync(oldDir, { recursive: true, force: true }); } catch {}
  writeJson(SETTINGS_FILE, { botNumber: newNumber, configAtSet: configBotNumber(), at: Date.now() });
  trustedChats.clear();
  stubHits.length = 0;
  await D.sendRichTelegramMessage(chatId,
    `<blockquote>🔄 <b>NOMOR BOT WA DIGANTI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Lama : <code>+${D.esc(oldNumber)}</code>\nBaru : <code>+${D.esc(newNumber)}</code>\n\n` +
    `Sesi nomor lama sudah dihapus. Kalau masih ada di Perangkat Tertaut WhatsApp nomor lama, hapus manual.\n` +
    `⏳ Meminta kode pairing untuk nomor baru...</blockquote>`, { parse_mode: 'HTML' }).catch(() => {});
  connectPayWA(chatId).catch(e => {
    D.sendRichTelegramMessage(chatId, `❌ Gagal menyambung WA: ${D.esc(e?.message || e)}`, { parse_mode: 'HTML' }).catch(() => {});
  });
}

// ── tes koneksi: bot kirim pesan + tombol ke WA owner, owner menekan / membalas, bot harus bisa membacanya ──
let testPending = null; // { chatId, timer }
let lastAutoTestAt = 0;

async function sendTestToOwner(chatId) {
  if (!pay || pay.status !== 'connected') return false;
  if (testPending?.timer) clearTimeout(testPending.timer);
  const text = `🧪 *TES KONEKSI WA PEMBAYARAN*\n\nTekan tombol di bawah, atau balas pesan ini dengan *tes*.\nKalau bot membalas, berarti bot bisa membaca pesanmu dan ACC lewat WhatsApp siap dipakai.`;
  const interactiveButtons = [{ name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '✅ Tes OK', id: 'mp_test' }) }];
  let delivered = 0;
  for (const n of ownerNumbers()) {
    try {
      try { await pay.sock.sendMessage(toJid(n), { text, footer: 'SCBIO Pembayaran Manual', interactiveButtons }); }
      catch { await pay.sock.sendMessage(toJid(n), { text }); }
      delivered++;
    } catch (e) { console.error(`[manualpay] gagal kirim tes ke ${n}:`, e?.message || e); }
  }
  if (!delivered) return false;
  const timer = setTimeout(() => {
    if (testPending?.timer !== timer) return;
    testPending = null;
    D.sendRichTelegramMessage(chatId,
      `<blockquote>⚠️ <b>TES KONEKSI BELUM DIBALAS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `Pesan tes terkirim ke WhatsApp owner, tapi bot belum menerima balasan.\n\n` +
      `Cek dulu:\n1. Di WhatsApp owner, tekan tombol atau ketik <b>tes</b> ke nomor bot <code>+${D.esc(botNumber())}</code>\n` +
      `2. Kalau tetap gagal, lihat log console (cari "gagal didekripsi") lalu coba /paywa fixsession\n` +
      `3. Pastikan bot hanya jalan di satu tempat. Dua proses dengan sesi yang sama merusak enkripsi.</blockquote>`,
      { parse_mode: 'HTML' }).catch(() => {});
  }, 90000);
  timer.unref?.();
  testPending = { chatId, timer };
  return true;
}

function purgeSignalSessions() {
  let removed = 0;
  try {
    for (const f of fs.readdirSync(payWaSessionDir())) {
      if (/^(session-|sender-key-|sender-key-memory-)/.test(f)) { fs.rmSync(path.join(payWaSessionDir(), f), { force: true }); removed++; }
    }
  } catch {}
  return removed;
}

function stopPayWA(wipe = false) {
  if (pay) {
    pay.stopped = true;
    try { pay.sock.end(undefined); } catch {}
    pay = null;
  }
  if (wipe) { try { fs.rmSync(payWaSessionDir(), { recursive: true, force: true }); } catch {} }
}

// Library WhatsApp untuk socket pembayaran. Urutan SAMA dengan bot utama (index.js importBaileys):
// MANUALPAY_BAILEYS_MODULE di config.js (kalau diisi), lalu @whiskeysockets/baileys (fork Sakata), lalu baileys-pay.
// Socket ini harus MEMBACA pesan owner, sedangkan sender cekbio cuma mengirim, jadi library-nya dipisah.
let baileysLib = null;
async function loadBaileys() {
  if (baileysLib) return baileysLib;
  const names = [CFG.MANUALPAY_BAILEYS_MODULE, '@whiskeysockets/baileys', 'baileys-pay'].filter((n, i, a) => n && a.indexOf(n) === i);
  let lastErr;
  for (const name of names) {
    try {
      const mod = await import(name);
      let version = '?', pkg = {};
      try { pkg = createRequire(import.meta.url)(`${name}/package.json`); }
      catch { try { pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'node_modules', name, 'package.json'), 'utf8')); } catch {} }
      version = pkg.version || '?';
      const src = String(pkg._resolved || pkg.repository?.url || pkg.repository || pkg.homepage || '').replace(/^git\+/, '');
      const sakata = /sakata/i.test(`${src} ${pkg.name || ''} ${pkg.description || ''}`);
      const realName = pkg.name && pkg.name !== name ? pkg.name : '';
      baileysLib = { mod, name, version, src, sakata, realName };
      console.log(`[manualpay] library WhatsApp: ${name}@${version}${realName ? ` (${realName})` : ''}${sakata ? ' (Sakata)' : ''}${src ? ' ' + src : ''}`);
      return baileysLib;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('library Baileys tidak ditemukan');
}

async function connectPayWA(notifyChatId = null) {
  if (!botNumber()) throw new Error('MANUALPAY_BOT_NUMBER di config.js masih kosong. Isi nomor bot WA pembayaran (dengan kode negara), atau pakai /paywa nomor 628xxx');
  if (!ownerNumbers().length) throw new Error('MANUALPAY_OWNER_NUMBERS di config.js masih kosong. Isi nomor WA owner yang menerima bukti transfer');
  const { mod: baileys } = await loadBaileys();
  const makeWASocket = baileys.makeWASocket ?? (typeof baileys.default === 'function' ? baileys.default : baileys.default?.makeWASocket);
  const { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = baileys;

  stopPayWA(false);
  fs.mkdirSync(payWaSessionDir(), { recursive: true });
  const number = botNumber();
  const { state, saveCreds } = await useMultiFileAuthState(payWaSessionDir());
  let version;
  // Sama dengan bot utama (Sakata): versi bawaan library dulu, cadangan WA Web terbaru
  try { ({ version } = await fetchLatestBaileysVersion()); }
  catch { try { const w = await baileys.fetchLatestWaWebVersion?.(); if (w?.version) version = w.version; } catch {} }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, D.BAILEYS_LOG) },
    logger: payLog,
    printQRInTerminal: false,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    // Setelan sama dengan bot utama dan sender cekbio (Sakata)
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => (jid ? jid.includes('meta_ai') : false),
    msgRetryCounterCache: new RetryCache(),
    getMessage: async (key) => sentCache.get(key?.id) || undefined,
  });

  // Simpan setiap pesan keluar supaya getMessage bisa mengirim ulang kalau HP owner minta retry
  const _sendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    const sent = await _sendMessage(jid, cleanWaContent(content), options);
    cacheSent(sent);
    return sent;
  };

  const sess = { sock, status: 'connecting', stopped: false };
  pay = sess;
  sock.ev.on('creds.update', saveCreds);
  attachPaySocket(sock);

  const isPaired = () => !!(sock.authState?.creds?.registered || sock.authState?.creds?.me);
  const notify = (html, extra = {}) => {
    if (!notifyChatId) return;
    D.sendRichTelegramMessage(notifyChatId, html, { parse_mode: 'HTML', ...extra }).catch(() => {});
  };

  let pairingRequested = false;
  const requestPair = async () => {
    if (pairingRequested || sess.stopped || isPaired()) return;
    pairingRequested = true;
    await D.richDelay(2500);
    let code = null, lastErr = null, useCustom = !!D.WA_PAIRING_CODE;
    for (let i = 0; i < 3 && !code && !sess.stopped; i++) {
      try {
        code = await sock.requestPairingCode(number, useCustom ? D.WA_PAIRING_CODE : undefined);
      } catch (e) {
        lastErr = e;
        if (useCustom && i === 0) useCustom = false; // fork tidak dukung kode custom, pakai kode bawaan
        await D.richDelay(1500);
      }
    }
    if (!code) {
      stopPayWA(true);
      notify(`❌ <b>GAGAL MINTA KODE PAIRING</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${D.esc(number)}</code>\n⚠️ ${D.esc(lastErr?.message?.slice(0, 100) || 'Unknown error')}\n\nCek MANUALPAY_BOT_NUMBER di config.js lalu coba /paywa lagi.`);
      return;
    }
    const formatted = code.match(/.{1,4}/g)?.join('-') || code;
    notify(
      `🔗 <b>KODE PAIRING WA PEMBAYARAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `📞 Nomor : <code>+${D.esc(number)}</code>\n🔑 Kode  : <code>${D.esc(formatted)}</code>\n\n` +
      `Buka WhatsApp di nomor itu, masuk ke <b>Perangkat Tertaut</b>, pilih <b>Tautkan Perangkat</b>, lalu <b>Tautkan dengan nomor telepon</b> dan masukkan kode di atas.\n⏳ Kode berlaku ±1 menit.`
    );
  };

  sock.ev.on('connection.update', async (u) => {
    if (sess.stopped) return;
    const { connection, lastDisconnect, qr } = u;

    if ((qr || connection === 'connecting') && !isPaired()) requestPair().catch(() => {});

    if (connection === 'open') {
      sess.status = 'connected';
      const num = sock.user?.id?.split(':')[0]?.split('@')[0] || number;
      const mismatch = num !== number ? `\n⚠️ Nomor tertaut beda dari config (<code>+${D.esc(number)}</code>).` : '';
      notify(`✅ <b>WA PEMBAYARAN AKTIF</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 Bot WA : <code>+${D.esc(num)}</code>\n👤 Owner  : ${ownerNumbers().map(n => `<code>+${D.esc(n)}</code>`).join(', ')}${mismatch}\n\nBukti transfer buyer akan diteruskan ke WhatsApp owner dengan tombol ACC / TOLAK.`);
      cleanStaleSessions(number);
      flushUnnotified().catch(() => {});
      flushForwards().catch(() => {});
      // Habis pairing / ganti nomor (dijalankan owner lewat Telegram): langsung tes apakah bot bisa membaca pesan owner
      if (notifyChatId && Date.now() - lastAutoTestAt > 10 * 60 * 1000) {
        lastAutoTestAt = Date.now();
        setTimeout(() => { sendTestToOwner(notifyChatId).catch(() => {}); }, 4000).unref?.();
      }
    }

    if (connection === 'close') {
      sess.status = 'disconnected';
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut || code === 401;

      if (!isPaired()) {
        stopPayWA(true);
        notify(`⌛ <b>PAIRING BERAKHIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKode pairing kedaluwarsa atau koneksi terputus.\nUlangi dengan /paywa.`);
        return;
      }
      if (loggedOut) {
        stopPayWA(true);
        D.sendRichTelegramMessage(D.OWNER_ID, `<blockquote>🔴 <b>WA PEMBAYARAN LOGOUT</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nSesi dikeluarkan dari WhatsApp.\nSambungkan ulang dengan /paywa.</blockquote>`, { parse_mode: 'HTML' }).catch(() => {});
        return;
      }
      await D.richDelay(3000);
      if (!sess.stopped) connectPayWA(notifyChatId).catch(() => {});
    }
  });
}

async function autoStartPayWA() {
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(payWaSessionDir(), 'creds.json'), 'utf8'));
    if (!creds?.me) throw new Error('belum pairing'); // belum pernah selesai pairing
    await connectPayWA(null);
  } catch {
    console.log(`[manualpay] WA pembayaran +${botNumber()} belum dipairing. Owner: ketik /paywa di Telegram.`);
    // Nomor bot berubah (masih ada sesi nomor lama): ingatkan owner supaya tidak mengira nomor lama masih dipakai
    const stale = staleSessionDirs(botNumber());
    if (stale.length) {
      D.sendRichTelegramMessage(D.OWNER_ID,
        `<blockquote>🔄 <b>NOMOR BOT WA PEMBAYARAN BERUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `Nomor aktif sekarang <code>+${D.esc(botNumber())}</code>, tapi belum dipairing.\n` +
        `Ketik /paywa untuk minta kode pairing. Sesi nomor lama tidak dipakai lagi.</blockquote>`,
        { parse_mode: 'HTML' }).catch(() => {});
    }
  }
}

function payStatusText() {
  const st = pay?.status === 'connected' ? '🟢 Tersambung' : pay?.status === 'connecting' ? '🟡 Menyambung' : '🔴 Tidak tersambung';
  const waiting = Object.values(D.getOrders()).filter(o => isManualOrder(o) && o.manual?.status === 'waiting_confirm').length;
  const linked = pay?.sock?.user?.id?.split(':')[0]?.split('@')[0] || null;
  const warn = linked && linked !== botNumber() ? `\n⚠️ Nomor yang tertaut (<code>+${D.esc(linked)}</code>) beda dari nomor aktif. Ketik /paywa nomor ${D.esc(botNumber())} untuk menyambung ulang.` : '';
  return `<blockquote>💳 <b>WA PEMBAYARAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Status  : ${st}\n📱 Bot WA : <code>+${D.esc(linked || botNumber())}</code>${warn}\n` +
    `📚 Library : <code>${D.esc(libLabel())}</code>\n` +
    `👤 Owner  : ${ownerNumbers().map(n => `<code>+${D.esc(n)}</code>`).join(', ')}\n` +
    `🧾 Menunggu ACC : <b>${waiting}</b>\n` +
    `📤 Forward bukti : ${fwEnabled() ? `${fwTargets().length} tujuan${fwStatusOn() ? ' + Status' : ''}` : 'nonaktif (atur di config.js)'}\n\n` +
    `/paywa forward : cek tujuan forward\n/paywa fwtes : tes kirim ke tujuan\n/paywa nomor 628xxx : ganti nomor bot\n/paywa tes : tes bot bisa baca pesan owner\n/paywa fixsession : reset enkripsi\n/paywa reset : hapus sesi dan pairing ulang</blockquote>`;
}

// ───────────────────────── ganti QRIS lewat Telegram ─────────────────────────
const qrisSeen = new Set();
const isSetQrisText = (t) => /^\/setqris(?:@\w+)?(?:\s|$)/i.test(String(t || '').trim());

function pickQrisImage(msg) {
  if (!msg) return null;
  const ph = msg.photo?.[msg.photo.length - 1];
  if (ph) return { file_id: ph.file_id, size: ph.file_size, compressed: true };
  const doc = msg.document;
  if (doc && /^image\/(jpeg|png|webp)$/i.test(String(doc.mime_type || ''))) return { file_id: doc.file_id, size: doc.file_size, compressed: false };
  return null;
}

function looksLikeImage(b) {
  if (!b || b.length < 12) return false;
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return true;                                   // JPEG
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return true;                              // PNG
  return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';               // WEBP
}

const SETQRIS_HELP =
  `<blockquote><b>GANTI QRIS</b>\n` +
  `1. Kirim gambar QRIS ke bot ini dengan caption <code>/setqris</code>\n` +
  `   (paling bagus kirim sebagai File atau Dokumen supaya tidak terkompres)\n` +
  `2. Atau balas gambar QRIS yang sudah ada dengan <code>/setqris</code>\n\n` +
  `Lihat QRIS yang aktif: /qris</blockquote>`;

async function handleSetQris(ctx, img) {
  const key = `${ctx.chat?.id}:${ctx.message?.message_id}`;
  if (qrisSeen.has(key)) return; // pesan yang sama bisa kena handler command dan handler foto
  qrisSeen.add(key);
  if (qrisSeen.size > 100) qrisSeen.delete(qrisSeen.values().next().value);

  if (!D.isOwner(ctx.from?.id)) return ctx.reply('<blockquote>Hanya owner yang bisa mengganti QRIS.</blockquote>', { parse_mode: 'HTML' });
  const target = MANUALPAY.QRIS_IMAGE;
  if (isUrlSource(target)) {
    return ctx.reply('<blockquote>QRIS di config.js berupa link, jadi tidak bisa diganti dari sini.\nUbah <code>MANUALPAY_QRIS_IMAGE</code> di config.js, atau ganti jadi path file (contoh <code>assets/qris.jpg</code>).</blockquote>', { parse_mode: 'HTML' });
  }
  if (!img) return ctx.reply(SETQRIS_HELP, { parse_mode: 'HTML' });
  if (img.size && img.size > MANUALPAY.MAX_PROOF_BYTES) {
    return ctx.reply('<blockquote>Gambar terlalu besar. Maksimal 8 MB.</blockquote>', { parse_mode: 'HTML' });
  }
  try {
    const link = await D.bot.telegram.getFileLink(img.file_id);
    const res = await fetch(String(link));
    if (!res.ok) throw new Error(`download ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MANUALPAY.MAX_PROOF_BYTES) throw new Error('file terlalu besar');
    if (!looksLikeImage(buf)) throw new Error('bukan file gambar JPG, PNG, atau WEBP');

    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) { try { fs.copyFileSync(target, `${target}.prev`); } catch {} }
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, target);
    try { D.warmRichImage?.(target); } catch {}

    await ctx.reply(
      `<blockquote><b>QRIS DIGANTI</b>\nMulai sekarang order baru memakai QRIS ini.\n` +
      `QRIS lama disimpan sebagai <code>${D.esc(path.basename(target))}.prev</code>.` +
      `${img.compressed ? '\n\nGambar dikirim sebagai foto, jadi kualitasnya sudah dikompres Telegram. Tes scan dulu, kalau gagal kirim ulang sebagai File.' : ''}</blockquote>`,
      { parse_mode: 'HTML' });
    try { await ctx.replyWithPhoto({ source: buf }, { caption: 'Ini QRIS yang sekarang dikirim ke buyer.' }); } catch {}
  } catch (e) {
    console.error('[manualpay] gagal ganti QRIS:', e?.message || e);
    await ctx.reply(`<blockquote>Gagal mengganti QRIS: ${D.esc(String(e?.message || e).slice(0, 120))}</blockquote>`, { parse_mode: 'HTML' }).catch(() => {});
  }
}

// ───────────────────────── init ─────────────────────────
export function initManualPay(deps) {
  D = deps;
  const { bot } = D;

  // Buyer batal sebelum kirim bukti
  bot.action(/^mpcancel_(.+)$/, async (ctx) => {
    await D.safeAnswer(ctx);
    const id = ctx.match[1];
    const o = D.getOrders()[id];
    if (!isManualOrder(o)) return;
    if (String(o.userId) !== String(ctx.from.id)) {
      try { await ctx.answerCbQuery('❌ Ini bukan order kamu.', { show_alert: true }); } catch {}
      return;
    }
    if (o.manual?.status !== 'awaiting_proof') {
      try { await ctx.answerCbQuery('Bukti sudah dikirim. Hubungi admin kalau mau dibatalkan.', { show_alert: true }); } catch {}
      return;
    }
    D.deleteOrder(id);
    D.upsertTransactionHistory(id, { status: 'CANCELLED', cancelledAt: Date.now() });
    await cleanupQrisMessage(o);
    await ctx.reply(`❌ Pembayaran <code>${D.esc(id)}</code> dibatalkan.`, { parse_mode: 'HTML' });
  });

  // Owner: ACC / TOLAK lewat tombol Telegram
  bot.action(/^mp([ar])_(.+)$/, async (ctx) => {
    await D.safeAnswer(ctx);
    if (!D.isOwner(ctx.from.id)) {
      try { await ctx.answerCbQuery('❌ Hanya owner.', { show_alert: true }); } catch {}
      return;
    }
    const approve = ctx.match[1] === 'a';
    const id = ctx.match[2].toUpperCase();
    const by = `TG:${ctx.from.id}`;
    let r;
    try { r = approve ? await manualApprove(id, by) : await manualReject(id, '', by); }
    catch (e) { r = { ok: false, error: e?.message || 'error' }; }
    const label = r.ok ? (approve ? '✅ SUDAH DI ACC' : '🚫 SUDAH DITOLAK')
      : r.error === 'already_processed' ? `⚠️ Sudah diproses (${r.status || '-'})`
      : r.error === 'busy' ? '⏳ Lagi diproses, coba lagi' : `❌ ${r.error}`;
    try { await ctx.editMessageReplyMarkup({ inline_keyboard: [[{ text: label, callback_data: 'mp_noop' }]] }); } catch {}
  });

  // Owner: sambungkan / cek WhatsApp pembayaran
  bot.command('paywa', async (ctx) => {
    if (!D.isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
    const arg = ctx.message.text.replace(/^\/paywa(@\w+)?/, '').trim().toLowerCase();
    if (arg === 'reset' || arg === 'logout') {
      stopPayWA(true);
      return ctx.reply('<blockquote>🗑 Sesi WA pembayaran dihapus.\nKetik /paywa untuk pairing ulang.</blockquote>', { parse_mode: 'HTML' });
    }
    if (/^(nomor|ganti|number)(\s|$)/.test(arg)) {
      const num = normNum(arg.replace(/^(nomor|ganti|number)\s*/, ''));
      if (!/^\d{10,15}$/.test(num)) {
        return ctx.reply('<blockquote>❌ Format salah. Tulis lengkap dengan kode negara.\nIndonesia : <code>/paywa nomor 6281234567890</code>\nJepang    : <code>/paywa nomor +81 70-9517-7778</code></blockquote>', { parse_mode: 'HTML' });
      }
      if (num === botNumber() && pay?.status === 'connected') {
        return ctx.reply(`<blockquote>ℹ️ Nomor <code>+${D.esc(num)}</code> sudah aktif dan tersambung.</blockquote>`, { parse_mode: 'HTML' });
      }
      return switchBotNumber(num, ctx.chat.id);
    }
    if (arg === 'forward' || arg === 'fw') {
      const lines = await checkForwardTargets();
      return ctx.reply(`<blockquote><b>FORWARD BUKTI TF</b>\n${lines.map(l => D.esc(l)).join('\n')}\n\nTes kirim ke tujuan: /paywa fwtes</blockquote>`, { parse_mode: 'HTML' });
    }
    if (arg === 'fwtes') {
      const lines = await sendForwardTest();
      return ctx.reply(`<blockquote><b>TES FORWARD</b>\n${lines.map(l => D.esc(l)).join('\n')}</blockquote>`, { parse_mode: 'HTML' });
    }
    if (arg === 'tes' || arg === 'test') {
      if (pay?.status !== 'connected') {
        return ctx.reply('<blockquote>⚠️ WA pembayaran belum tersambung. Ketik /paywa dulu.</blockquote>', { parse_mode: 'HTML' });
      }
      const ok = await sendTestToOwner(ctx.chat.id);
      return ctx.reply(ok
        ? '<blockquote>🧪 Pesan tes dikirim ke WhatsApp owner. Tekan tombol atau balas <b>tes</b>, hasilnya muncul di sini dalam 90 detik.</blockquote>'
        : '<blockquote>❌ Pesan tes gagal dikirim ke WhatsApp owner. Cek log console.</blockquote>', { parse_mode: 'HTML' });
    }
    if (arg === 'fixsession' || arg === 'fixsesi') {
      // Hapus sesi Signal (session-*, sender-key-*) tapi simpan creds.json, jadi TIDAK perlu pairing ulang.
      stopPayWA(false);
      const removed = purgeSignalSessions();
      trustedChats.clear();
      await ctx.reply(`<blockquote>🧹 Sesi enkripsi direset (${removed} file dihapus), pairing tetap aman.\n⏳ Menyambung ulang WA pembayaran...</blockquote>`, { parse_mode: 'HTML' });
      connectPayWA(ctx.chat.id).catch(e => ctx.reply(`❌ Gagal menyambung WA: ${D.esc(e?.message || e)}`, { parse_mode: 'HTML' }).catch(() => {}));
      return;
    }
    if (pay?.status === 'connected' || pay?.status === 'connecting') {
      return ctx.reply(payStatusText(), { parse_mode: 'HTML' });
    }
    await ctx.reply(`<blockquote>⏳ Menyambungkan WhatsApp pembayaran <code>+${D.esc(botNumber())}</code>...</blockquote>`, { parse_mode: 'HTML' });
    connectPayWA(ctx.chat.id).catch(e => {
      ctx.reply(`❌ Gagal menyambung WA: ${D.esc(e?.message || e)}`, { parse_mode: 'HTML' }).catch(() => {});
    });
  });

  // Owner: lihat dan ganti QRIS pembayaran manual
  bot.command('setqris', async (ctx) => {
    const img = pickQrisImage(ctx.message) || pickQrisImage(ctx.message?.reply_to_message);
    return handleSetQris(ctx, img);
  });
  bot.command('qris', async (ctx) => {
    if (!D.isOwner(ctx.from?.id)) return ctx.reply('<blockquote>Hanya owner.</blockquote>', { parse_mode: 'HTML' });
    const photo = loadQrisPhoto();
    if (!photo) return ctx.reply('<blockquote>QRIS belum ada. Kirim gambar QRIS dengan caption <code>/setqris</code>.</blockquote>', { parse_mode: 'HTML' });
    const where = isUrlSource(MANUALPAY.QRIS_IMAGE) ? MANUALPAY.QRIS_IMAGE : path.relative(__dirname, MANUALPAY.QRIS_IMAGE) || MANUALPAY.QRIS_IMAGE;
    return ctx.replyWithPhoto(photo, { caption: `<blockquote>QRIS yang sekarang dikirim ke buyer
Lokasi: <code>${D.esc(where)}</code>
Ganti: /setqris</blockquote>`, parse_mode: 'HTML' });
  });

  // Bukti transfer berupa foto / screenshot
  bot.on('photo', async (ctx, next) => {
    if (isSetQrisText(ctx.message?.caption)) return handleSetQris(ctx, pickQrisImage(ctx.message));
    const uid = ctx.from?.id;
    if (!uid) return next();
    const found = findAwaitingOrder(uid);
    if (!found) return next();
    const photos = ctx.message.photo || [];
    const best = photos[photos.length - 1];
    if (!best) return next();
    return handleProof(ctx, found, best.file_id, best.file_size, 'jpg');
  });

  // Bukti transfer yang dikirim sebagai file gambar
  bot.on('document', async (ctx, next) => {
    if (isSetQrisText(ctx.message?.caption)) return handleSetQris(ctx, pickQrisImage(ctx.message));
    const uid = ctx.from?.id;
    if (!uid) return next();
    const doc = ctx.message.document;
    if (!/^image\/(jpeg|png|webp)$/i.test(String(doc?.mime_type || ''))) return next();
    const found = findAwaitingOrder(uid);
    if (!found) return next();
    const ext = /png/i.test(doc.mime_type) ? 'png' : /webp/i.test(doc.mime_type) ? 'webp' : 'jpg';
    return handleProof(ctx, found, doc.file_id, doc.file_size, ext);
  });

  return {
    startManualPayment,
    startServices() {
      autoStartPayWA().catch(() => {});
      setInterval(() => { expireStaleOrders().catch(() => {}); }, 60 * 1000).unref?.();
      setInterval(() => { flushUnnotified().catch(() => {}); flushForwards().catch(() => {}); }, 30 * 1000).unref?.();
      setInterval(pruneOldProofs, 6 * 3600 * 1000).unref?.();
      pruneOldProofs();
    },
  };
}
