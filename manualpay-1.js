// ========== MANUAL PAYMENT (QRIS statis + bukti transfer, ACC lewat WhatsApp) ==========
//
// Alur:
//   1. Buyer pilih paket di Telegram, bot kirim gambar QRIS owner beserta nominal dan order ID
//   2. Buyer bayar, lalu kirim screenshot bukti transfer ke chat bot Telegram
//   3. Bot meneruskan bukti itu ke WhatsApp owner lewat nomor bot WA khusus pembayaran
//      (sesi Baileys terpisah dari sender Cek Bio) lengkap dengan tombol ✅ ACC / ❌ TOLAK
//   4. Owner tekan tombol di WhatsApp (atau balas "acc" / "tolak alasan")
//   5. Bot Telegram mengaktifkan premium buyer, atau mengabari kalau ditolak
//
// Nomor diatur di config.js: MANUALPAY_BOT_NUMBER & MANUALPAY_OWNER_NUMBERS.
// Semua fungsi dari index.js dikirim lewat initManualPay(deps) supaya file ini berdiri sendiri.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import * as CFG from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MANUALPAY = {
  // Gambar QRIS owner (yang dikirim ke buyer)
  QRIS_IMAGE: process.env.MANUAL_QRIS_IMAGE || path.join(__dirname, 'assets', 'qris.jpg'),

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
  COUNTER_FILE: path.join('database', 'manualpay_counter.json'),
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

// Nomor order pendek (1, 2, 3, ...) supaya owner cukup ketik ".acc 7" tanpa Order ID panjang
function nextOrderNo() {
  const c = readJson(MANUALPAY.COUNTER_FILE, { n: 0 });
  const n = (Number(c?.n) || 0) + 1;
  try { writeJson(MANUALPAY.COUNTER_FILE, { n }); } catch {}
  return n;
}
function ensureNo(orderId) {
  const o = D.getOrders()[orderId];
  if (!isManualOrder(o)) return null;
  if (o.manual?.no) return o.manual.no;
  const no = nextOrderNo();
  o.manual = { ...(o.manual || {}), no };
  D.saveOrder(orderId, o);
  return no;
}
function findOrderByNo(no) {
  const want = String(Number(no));
  let hit = null;
  for (const [id, o] of Object.entries(D.getOrders())) {
    if (!isManualOrder(o) || String(o.manual?.no ?? '') !== want) continue;
    if (!hit || o.manual?.status === 'waiting_confirm') hit = id;
  }
  return hit;
}

function normNum(raw) {
  let n = String(raw ?? '').replace(/\D/g, '');
  if (n.startsWith('0')) n = '62' + n.slice(1);
  else if (n.startsWith('8')) n = '62' + n;
  return n;
}

const botNumber = () => normNum(CFG.MANUALPAY_BOT_NUMBER || '6288308625986');
const ownerNumbers = () => {
  const raw = CFG.MANUALPAY_OWNER_NUMBERS ?? (CFG.MANUALPAY_OWNER_NUMBER ? [CFG.MANUALPAY_OWNER_NUMBER] : ['6285711470387']);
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

// ───────────────────────── buat order manual ─────────────────────────
export async function startManualPayment(ctx, productKey) {
  const product = D.loadPricing()[productKey];
  if (!product) return ctx.reply('❌ Produk tidak ditemukan.');
  if (!fs.existsSync(MANUALPAY.QRIS_IMAGE)) {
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

  const sent = await ctx.replyWithPhoto({ source: fs.readFileSync(MANUALPAY.QRIS_IMAGE) }, {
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
      dupOf, waNotifiedAt: null, no: cur.manual?.no || nextOrderNo(),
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


// ───────────────────────── ACC lewat Telegram (jalur cadangan, tidak tergantung WhatsApp) ─────────────────────────
async function notifyOwnerTG(orderId) {
  if (tgLock.has(orderId)) return false;
  tgLock.add(orderId);
  try {
    ensureNo(orderId);
    const o = D.getOrders()[orderId];
    if (!isManualOrder(o) || o.manual?.status !== 'waiting_confirm' || o.manual?.tgNotifiedAt) return false;
    const m = o.manual || {};
    const who = [o.firstName, o.username ? `@${o.username}` : null].filter(Boolean).join(' ') || '-';
    const caption =
      `<blockquote>💳 <b>BUKTI PEMBAYARAN MANUAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `🔢 No. Order : <b>${D.esc(String(m.no ?? '-'))}</b>\n🆔 Order : <code>${D.esc(orderId)}</code>\n👤 Buyer : ${D.esc(who)}\n🔢 TG ID : <code>${D.esc(String(o.userId))}</code>\n` +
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

// ═════════════════════════ WHATSAPP (ACC / TOLAK) ═════════════════════════
let pay = null; // { sock, status: 'connecting'|'connected'|'disconnected', stopped }
const trustedChats = new Set(); // hanya chat yang sebelumnya terverifikasi sebagai owner
const seenMsg = new Map(); // message ID -> timestamp (dedupe dengan TTL)
const wiredSockets = new WeakSet();

// ── pola dari Furina: cache retry + getMessage supaya WA bisa kirim ulang pesan yang gagal didekripsi ──
// Cache sederhana (Map) dengan API yang dipakai Baileys, jadi tidak perlu install node-cache.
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

// Logger Baileys untuk socket pembayaran: biasanya diam, tapi masalah dekripsi/sesi dicetak ke console.
const payLog = (() => {
  let shown = 0;
  const show = (level, obj, msg) => {
    // Semua warn/error dicetak (maks 200 baris per proses) supaya penyebab gagal dekripsi kelihatan
    if (shown >= 200) return;
    const text = [typeof msg === 'string' ? msg : '', obj?.err?.message, obj?.error?.message, obj?.err?.name, obj?.message, obj?.jid && `jid=${String(obj.jid).replace(/\d(?=\d{4})/g, '*')}`]
      .filter(Boolean).join(' | ');
    if (!text) return;
    shown++;
    console.warn(`[manualpay] baileys ${level}: ${text.slice(0, 240)}`);
  };
  const l = { level: 'warn', trace() {}, debug() {}, info() {}, warn: (o, m) => show('warn', o, m), error: (o, m) => show('error', o, m), fatal: (o, m) => show('fatal', o, m), child() { return l; } };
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

  // Gagal dekripsi dari owner berulang = sesi enkripsi rusak. Bersihkan otomatis (creds tetap), maksimal sekali per 30 menit.
  const nowT = Date.now();
  stubHits.push(nowT);
  while (stubHits.length && nowT - stubHits[0] > 180000) stubHits.shift();
  if (stubHits.length >= 2 && nowT - lastHealAt > 30 * 60 * 1000) {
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
        `Ketik manual aja: *.acc NOMOR* atau *.tolak NOMOR alasan*\n\n` + waList() });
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

async function resolveJidFromSocket(sock, jid) {
  if (!jid || typeof jid !== 'string') return null;
  if (!jid.endsWith('@lid')) return jid;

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

function rememberSent(messageId, orderId) {
  if (!messageId) return;
  const map = readJson(MANUALPAY.MSGMAP_FILE, {});
  map[messageId] = { orderId, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 300) {
    keys.sort((a, b) => map[a].at - map[b].at).slice(0, keys.length - 300).forEach(k => delete map[k]);
  }
  try { writeJson(MANUALPAY.MSGMAP_FILE, map); } catch {}
}
const sentOrderOf = (messageId) => (messageId ? readJson(MANUALPAY.MSGMAP_FILE, {})[messageId]?.orderId || null : null);

function buildOwnerCaption(id, o) {
  const m = o.manual || {};
  const who = [o.firstName, o.username ? `@${o.username}` : null].filter(Boolean).join(' ') || '-';
  let t = `💳 *BUKTI PEMBAYARAN MANUAL*\n`;
  t += `━━━━━━━━━━━━━━━━━━\n`;
  const no = m.no || o.manual?.no;
  t += `🔢 No. Order : *${no ?? '-'}*\n`;
  t += `🆔 Order : \`${id}\`\n`;
  t += `👤 Buyer : ${who}\n`;
  t += `🔢 TG ID : ${o.userId}\n`;
  t += `📦 Produk : ${o.productLabel}\n`;
  t += `⏱ Durasi : ${o.duration}\n`;
  t += `💰 Nominal : *${rp(o.amount)}*\n`;
  t += `🕐 Bukti masuk : ${fmtTime(m.proofAt || Date.now())}\n`;
  if (m.dupOf) t += `\n⚠️ *Foto bukti ini sama persis dengan bukti order ${m.dupOf}.* Cek mutasi dulu sebelum ACC!\n`;
  t += `━━━━━━━━━━━━━━━━━━\n`;
  t += `Balas dengan:\n`;
  t += `*.acc ${no ?? 'NOMOR'}*  → terima\n`;
  t += `*.tolak ${no ?? 'NOMOR'} alasan*  → tolak`;
  return t;
}

async function sendWithButtons(sock, jid, image, caption, orderId) {
  // Tombol dimatikan sementara: owner membalas ".acc NOMOR" / ".tolak NOMOR alasan"
  return await sock.sendMessage(jid, image ? { image, caption } : { text: caption });
}

/** Teruskan bukti satu order ke WhatsApp owner. Return true kalau minimal satu nomor menerima. */
export async function notifyOwnerWA(orderId) {
  if (!pay || pay.status !== 'connected') return false;
  if (notifyLock.has(orderId)) return false;
  notifyLock.add(orderId);
  try {
    ensureNo(orderId);
    const o = D.getOrders()[orderId];
    if (!isManualOrder(o) || o.manual?.status !== 'waiting_confirm' || o.manual?.waNotifiedAt) return false;

    let image = null;
    try { if (o.manual.proofFile && fs.existsSync(o.manual.proofFile)) image = fs.readFileSync(o.manual.proofFile); } catch {}
    const caption = buildOwnerCaption(orderId, o) + (image ? '' : '\n\n⚠️ File bukti tidak ditemukan di server.');

    let delivered = 0;
    for (const n of ownerNumbers()) {
      try {
        const sent = await sendWithButtons(pay.sock, toJid(n), image, caption, orderId);
        rememberSent(sent?.key?.id, orderId);
        delivered++;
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
  for (const [id] of waiting) ensureNo(id);
  const unpaid = orders.filter(([, o]) => o.manual?.status !== 'waiting_confirm');
  let t = `💳 *ORDER MANUAL TERBUKA*\n\n`;
  if (waiting.length) {
    t += `🧾 *Menunggu ACC (${waiting.length})*\n`;
    for (const [id, o] of waiting.slice(0, 15)) {
      t += `> *No. ${D.getOrders()[id]?.manual?.no ?? '-'}* \`${id}\`\n   👤 ${o.username ? '@' + o.username : o.userId}\n   📦 ${o.productLabel}\n   💰 ${rp(o.amount)}\n${o.manual?.dupOf ? `   ⚠️ bukti sama dengan ${o.manual.dupOf}\n` : ''}`;
    }
    t += `\n`;
  }
  if (unpaid.length) {
    t += `⏳ *Belum kirim bukti (${unpaid.length})*\n`;
    for (const [id, o] of unpaid.slice(0, 10)) t += `> \`${id}\` ${rp(o.amount)}\n`;
    t += `\n`;
  }
  t += `Ketik *.acc NOMOR* atau *.tolak NOMOR alasan*`;
  return t;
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
  if (timestampMs > 0 && Date.now() - timestampMs > 5 * 60 * 1000) {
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
  const matchedOwner = [...ids].find(n => owners.includes(n)) || null;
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
  if (ownerMatch) trustedChats.add(chat);

  // Centang biru: tandai pesan owner sudah dibaca bot (seperti autoread di Furina)
  try { await sock.readMessages([msg.key]); } catch {}

  const by = `WA:${matchedOwner || [...ids][0] || 'owner'}`;
  const sendOptions = chat === remoteJid ? { quoted: msg } : undefined;
  const say = async (t) => {
    try { await sock.sendMessage(chat, { text: t }, sendOptions); }
    catch (e) { console.error('[manualpay] gagal mengirim respons ke owner:', e?.message || e); }
  };

  console.log(`[manualpay] perintah owner terdeteksi: type=${upsertType}, button=${Boolean(buttonId)}, textPresent=${Boolean(text)}, replyMapMatch=${Boolean(repliedOrderId)}, quotedOrderPresent=${Boolean(quotedOrderId)}`);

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
    const nm = rest.match(/^#?(\d{1,6})\b\s*([\s\S]*)$/);
    if (idm) { orderId = idm[0].toUpperCase(); reason = rest.replace(idm[0], '').trim(); }
    else if (nm) {
      reason = nm[2].trim();
      orderId = findOrderByNo(nm[1]);
      if (!orderId) return void say(`❌ Nomor order *${nm[1]}* tidak ditemukan (mungkin sudah diproses).\nKetik *.list* untuk lihat order yang menunggu.`);
    } else {
      reason = rest;
      orderId = repliedOrderId || quotedOrderId || null;
    }
    if (!orderId) {
      console.warn(`[manualpay] perintah ${action} masuk tetapi order tidak terbaca; hasReply=${Boolean(stanzaId)}, replyMapMatch=${Boolean(repliedOrderId)}, quotedOrderPresent=${Boolean(quotedOrderId)}`);
      return void say(`ℹ️ Order tidak terbaca. Ketik *.acc NOMOR* (contoh: *.acc 7*).\nDaftar order: *.list*`);
    }
  }

  try {
    if (action === 'acc') {
      const r = await manualApprove(orderId, by);
      if (r.ok) {
        return void say(
          `✅ *PEMBAYARAN DI-ACC*\n\n> Order: \`${orderId}\`\n> Buyer: ${r.order.username ? '@' + r.order.username : r.order.userId}\n` +
          `> Produk: ${r.order.productLabel}\n> Nominal: ${rp(r.order.amount)}\n\nPremium buyer sudah aktif dan dia sudah dikabari di Telegram.`);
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

async function connectPayWA(notifyChatId = null) {
  const baileys = await import('@whiskeysockets/baileys');
  const makeWASocket = baileys.default ?? baileys.makeWASocket;
  const { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = baileys;

  stopPayWA(false);
  fs.mkdirSync(payWaSessionDir(), { recursive: true });
  const number = botNumber();
  const { state, saveCreds } = await useMultiFileAuthState(payWaSessionDir());
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, D.BAILEYS_LOG) },
    logger: payLog,
    printQRInTerminal: false,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    // ── disamakan dengan struktur Furina ──
    markOnlineOnConnect: true,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 10000,
    fireInitQueries: true,
    defaultQueryTimeoutMs: undefined,
    msgRetryCounterCache: new RetryCache(),
    getMessage: async (key) => sentCache.get(key?.id) || undefined,
  });

  // Simpan setiap pesan keluar supaya getMessage bisa mengirim ulang kalau HP owner minta retry
  const _sendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    const sent = await _sendMessage(jid, content, options);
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
      flushUnnotified().catch(() => {});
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
    if (!creds?.me) return; // belum pernah selesai pairing
    await connectPayWA(null);
  } catch {
    console.log('[manualpay] WA pembayaran belum dipairing. Owner: ketik /paywa di Telegram.');
  }
}

function payStatusText() {
  const st = pay?.status === 'connected' ? '🟢 Tersambung' : pay?.status === 'connecting' ? '🟡 Menyambung' : '🔴 Tidak tersambung';
  const waiting = Object.values(D.getOrders()).filter(o => isManualOrder(o) && o.manual?.status === 'waiting_confirm').length;
  return `<blockquote>💳 <b>WA PEMBAYARAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Status  : ${st}\n📱 Bot WA : <code>+${D.esc(botNumber())}</code>\n` +
    `👤 Owner  : ${ownerNumbers().map(n => `<code>+${D.esc(n)}</code>`).join(', ')}\n` +
    `🧾 Menunggu ACC : <b>${waiting}</b>\n\nKetik /paywa reset kalau mau hapus sesi dan pairing ulang.</blockquote>`;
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
    const label = r.ok ? (approve ? '✅ SUDAH DI-ACC' : '🚫 SUDAH DITOLAK')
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

  // Bukti transfer berupa foto / screenshot
  bot.on('photo', async (ctx, next) => {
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
      setInterval(() => { flushUnnotified().catch(() => {}); }, 30 * 1000).unref?.();
      setInterval(pruneOldProofs, 6 * 3600 * 1000).unref?.();
      pruneOldProofs();
    },
  };
}
