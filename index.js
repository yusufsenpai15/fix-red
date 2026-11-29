import { Telegraf, Markup } from 'telegraf';
import { ImapFlow } from 'imapflow';
import fs from 'fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'path';
import sharp from 'sharp';
import qrcode from 'qrcode';
import axios from 'axios';
import https from 'node:https';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

import {
  TELEGRAM_BOT_TOKEN, OWNER_ID, BOT_USERNAME_STATIC,
  CHANNEL_ID, CHANNEL_LINK,
  CHANNEL_2_ID, CHANNEL_2_LINK,
  BOT_CREATOR, BOT_VERSION, BOT_TYPE,
  PAKASIR_API_KEY, PAKASIR_SLUG, PAKASIR_BASE,
  SANPAY_API_KEY, SANPAY_BASE,
  HOOSE_API_KEY, HOOSE_BASE,
  FIX_TARGET_EMAIL, REFERRAL_FIX_CREDITS,
  DEFAULT_REWARD_RATE, DEFAULT_MIN_WD,
  DEFAULT_PRICING,
  SENDER_DAILY_LIMIT, FREE_PLUS_PRICE,
  CONTACT_ADMIN_1, CONTACT_ADMIN_2,
  START_IMAGE_URL, VIP_IMAGE_URL, DEVELOPER_URL,
  DB_DIR,
  PREMIUM_FILE, ADMIN_FILE, OWNERS_FILE,
  SMTP_FILE, SMTP_STATS_FILE, USERS_FILE,
  PRICING_FILE, HISTORY_DB, SETTINGS_DB, REFERRAL_FILE, ORDERS_FILE, WD_FILE, BAN_FILE, REDEEM_FILE, MAINTENANCE_FILE,
  BOT_CHATS_FILE, DAILY_USAGE_FILE, PROMO_FILE,
  FIX_REACTIONS,
} from './config.js';
import { getSettings, setSetting } from './settings.js';
import { analyzeEmailReply, generateSuccessAIMessage, generateErrorAIMessage, askAI } from './ai.js';
import { initManualPay, MANUALPAY } from './manualpay.js';
import * as APP_CFG from './config.js';
import { initDownloader } from './downloader.js';
import { cleanText, cleanLabel } from './textclean.js';

if (!TELEGRAM_BOT_TOKEN || !OWNER_ID) {
  console.error('\n[SETUP] config.js belum diisi.\nIsi minimal TELEGRAM_BOT_TOKEN (dari @BotFather) dan OWNER_ID (ID Telegram kamu), lalu jalankan ulang bot.\n');
  process.exit(1);
}
const bot = new Telegraf(TELEGRAM_BOT_TOKEN);

// Brand untuk sapaan dan kartu struk. Isi BOT_BRAND di config.js (kosong = netral).
const BOT_BRAND = String(APP_CFG.BOT_BRAND ?? '').trim();
const svgSafe = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BRAND_LOGO = svgSafe((BOT_BRAND || 'BOT').toUpperCase().slice(0, 8));
const BRAND_FOOT = svgSafe(`${BOT_BRAND ? BOT_BRAND.toUpperCase() + ' ' : ''}PREM BOTZ`);
let BOT_USERNAME = BOT_USERNAME_STATIC;
const STARTED_AT = Date.now();

// ═══════════════════════════════════════════
//  UTIL JSON DB
// ═══════════════════════════════════════════
function initFile(file, def) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(def, null, 2), 'utf8');
}
function readDb(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeDb(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

// ═══════════════════════════════════════════
//  FIX EMAIL TEMPLATE + SERVER MONITOR DB
// ═══════════════════════════════════════════
const MONITOR_FILE = path.join(DB_DIR, 'monitor.json');

const DEFAULT_FIX_EMAIL_SUBJECT = 'Permohonan Bantuan Aktivasi WhatsApp';

const DEFAULT_FIX_EMAIL_TEMPLATE = [
  'Halo Tim Dukungan WhatsApp,',
  '',
  'Saya ingin mengajukan permohonan bantuan terkait kendala pada proses masuk ke akun WhatsApp saya. Saat ini saya tidak dapat login ke akun tersebut karena muncul pemberitahuan “Login tidak tersedia untuk saat ini”. Akibatnya, proses masuk berhenti dan saya tidak dapat menggunakan akun saya seperti biasanya.',
  '',
  'Saya memahami bahwa WhatsApp menerapkan sistem keamanan dan verifikasi untuk melindungi pengguna serta akun dari aktivitas yang tidak sah. Namun, saya merasa kendala yang saya alami mungkin berkaitan dengan pemeriksaan keamanan atau pembatasan otomatis pada proses autentikasi. Oleh karena itu, saya ingin meminta agar status akun saya dapat diperiksa kembali oleh tim WhatsApp.',
  '',
  'Saya adalah pemilik dan pengguna sah dari nomor yang terkait dengan akun tersebut. Saya tidak bermaksud melakukan aktivitas yang melanggar ketentuan WhatsApp. Apabila sistem mendeteksi aktivitas yang dianggap tidak biasa atau membutuhkan verifikasi tambahan, saya bersedia mengikuti prosedur pemeriksaan yang diperlukan untuk memastikan kepemilikan akun.',
  '',
  'Saya sangat berharap tim WhatsApp dapat melakukan peninjauan terhadap kondisi login akun saya dan memeriksa apakah terdapat kesalahan sistem, pembatasan sementara, atau masalah keamanan yang menyebabkan pesan “Login tidak tersedia untuk saat ini” muncul.',
  '',
  'Apabila diperlukan, saya siap memberikan informasi tambahan yang relevan dan melakukan verifikasi sesuai prosedur resmi. Saya juga memohon agar setelah pemeriksaan selesai, akses login akun saya dapat dipulihkan apabila tidak ditemukan pelanggaran atau masalah keamanan yang mengharuskan pembatasan tetap diberlakukan.',
  '',
  'Mohon bantuannya untuk meninjau kasus ini secara menyeluruh. Saya berharap permasalahan login ini dapat diselesaikan sehingga saya dapat kembali mengakses dan menggunakan akun WhatsApp saya secara normal.',
  '',
  'Terima kasih atas waktu, bantuan, dan perhatian dari Tim Dukungan WhatsApp.',
  '',
  'Hormat saya,',
  '${nomor}.'
].join('\n');

function getMonitorDb() {
  const d = readDb(MONITOR_FILE, {});
  return d && typeof d === 'object' ? d : {};
}

function getFixEmailTemplate() {
  const d = getMonitorDb();
  const tpl = typeof d.emailTemplate === 'string' && d.emailTemplate.trim() ? d.emailTemplate : DEFAULT_FIX_EMAIL_TEMPLATE;
  if (d.emailTemplate !== tpl) {
    try {
      writeDb(MONITOR_FILE, {
        ...d,
        emailTemplate: tpl,
        templateUpdatedAt: d.templateUpdatedAt || Date.now(),
        lastUpdatedAt: d.lastUpdatedAt || Date.now(),
      });
    } catch {}
  }
  return tpl;
}

function getFixEmailSubject() {
  const d = getMonitorDb();
  const subject = typeof d.emailSubject === 'string' && d.emailSubject.trim()
    ? d.emailSubject.trim()
    : DEFAULT_FIX_EMAIL_SUBJECT;
  if (d.emailSubject !== subject) {
    try {
      writeDb(MONITOR_FILE, {
        ...d,
        emailSubject: subject,
        subjectUpdatedAt: d.subjectUpdatedAt || Date.now(),
        lastUpdatedAt: d.lastUpdatedAt || Date.now(),
      });
    } catch {}
  }
  return subject;
}

function saveFixEmailSubject(subject, updatedBy) {
  const value = String(subject || '').replace(/\s+/g, ' ').trim();
  if (!value) throw new Error('Subject email tidak boleh kosong.');
  if (value.length > 200) throw new Error('Subject terlalu panjang. Maksimal 200 karakter.');
  const old = getMonitorDb();
  const now = Date.now();
  writeDb(MONITOR_FILE, {
    ...old,
    emailSubject: value,
    subjectUpdatedAt: now,
    subjectUpdatedBy: updatedBy || null,
    lastUpdatedAt: now,
  });
  return value;
}

function renderFixEmailSubject(nomor) {
  const number = String(nomor || '');
  return getFixEmailSubject()
    .replaceAll('${nomor}', number)
    .replaceAll('{{nomor}}', number);
}

function saveFixEmailTemplate(template, updatedBy) {
  const value = String(template || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!value) throw new Error('Template email tidak boleh kosong.');
  if (value.length > 12000) throw new Error('Template terlalu panjang. Maksimal 12000 karakter.');
  const old = getMonitorDb();
  const now = Date.now();
  writeDb(MONITOR_FILE, {
    ...old,
    emailTemplate: value,
    templateUpdatedAt: now,
    templateUpdatedBy: updatedBy || null,
    lastUpdatedAt: now,
  });
  return value;
}

function renderFixEmailTemplate(nomor) {
  const number = String(nomor || '');
  return getFixEmailTemplate()
    .replaceAll('${nomor}', number)
    .replaceAll('{{nomor}}', number);
}

// ═══════════════════════════════════════════
//  MULTI-TEMPLATE (FIX MERAH & RISET OTP) : 5 slot per fitur, bisa diedit dari bot
// ═══════════════════════════════════════════
const TEMPLATES_FILE = path.join(DB_DIR, 'templates.json');
const TPL_SLOT_COUNT = 5;
const TPL_KINDS = {
  fix: { title: 'FIX MERAH', icon: '⚡', cmd: '/fix' },
  otp: { title: 'RISET OTP', icon: '🧪', cmd: '/risetotp' },
};
const TPL_DEFAULTS = {
  "fix": {
    "1": {
      "label": "MT 1 Login",
      "subject": "Login not available on ${nomor}",
      "body": "Dear WhatsApp support center. I would like to report about my number get login not available, i need this number for working and business, many important things on my WhatsApp account. Please fix this problem and let me log in to my own account ${nomor} Regards."
    },
    "2": {
      "label": "MT 2 Login B",
      "subject": "Unable to login ${nomor}",
      "body": "Dear WhatsApp support center. I am writing to report that my number shows login not available, i really need this number for my daily work and business communication. Please help me fix this and restore access to my own account. ${nomor} Thank you."
    },
    "3": {
      "label": "MT 3 Login C",
      "subject": "Account access problem ${nomor}",
      "body": "Hi WhatsApp support center. My number cannot login to WhatsApp anymore, this number is very important for my work and business, i use it to talk with my clients every day. Please help me get access back to my own account. ${nomor} Best regards."
    },
    "4": {
      "label": "MT 4 Login D",
      "subject": "Please restore access ${nomor}",
      "body": "To the WhatsApp support center. I would like to report a problem with my number, it shows login not available and i can no longer open my account. This number is important for my business and many people contact me here. Please fix this and let me login again. ${nomor} Thanks."
    },
    "5": {
      "label": "MT 5 Login E",
      "subject": "Help with my number ${nomor}",
      "body": "Dear WhatsApp support center. I need help, my number cannot be used to login anymore and this is affecting my work and business a lot. Please check my account and let me access it again as soon as possible. ${nomor} Regards."
    }
  },
  "otp": {
    "1": {
      "label": "MT 1 Timer",
      "subject": "Verification code timer ${nomor}",
      "body": "Dear WhatsApp support center. I would like to report that i am trying to verify my number but a waiting timer is blocking me from requesting a new code. I need this number for my work and business. Please help me so i can verify and use my account again. ${nomor} Regards."
    },
    "2": {
      "label": "MT 2 Timer B",
      "subject": "Cannot request code ${nomor}",
      "body": "Dear WhatsApp support center. I am writing to report that i cannot request a new verification code for my number, a timer keeps blocking me. This number is important for my business and daily communication. Please help reset this so i can verify. ${nomor} Thank you."
    },
    "3": {
      "label": "MT 3 SMS",
      "subject": "SMS code not arriving ${nomor}",
      "body": "Hi WhatsApp support center. The verification SMS for my number is not arriving and now i am stuck with a waiting timer. I really need this number for my work and business. Please check and help me verify my account again. ${nomor} Best regards."
    },
    "4": {
      "label": "MT 4 Timer C",
      "subject": "Please reset my verification ${nomor}",
      "body": "To the WhatsApp support center. I would like to report a problem verifying my number, i keep getting a waiting timer every time i request a code. This number is very important for my business. Please help me verify it again. ${nomor} Thanks."
    },
    "5": {
      "label": "MT 5 Timer D",
      "subject": "Need help verifying ${nomor}",
      "body": "Dear WhatsApp support center. I need help, my number is stuck on a verification timer and i cannot get a new code. I use this number for my work and business so this is urgent for me. Please help me resolve this. ${nomor} Regards."
    }
  }
};

// Naikkan angka ini kalau isi TPL_DEFAULTS diganti. Template hasil edit lama di templates.json
// akan dicadangkan lalu dikosongkan sekali saja, supaya template bawaan yang baru benar-benar dipakai.
const TPL_VERSION = 2;

function tplLoad() {
  let d = readDb(TEMPLATES_FILE, {});
  d = d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  if (d.__v !== TPL_VERSION) {
    const hasCustom = Object.keys(d).some(k => k !== '__v' && d[k] && typeof d[k] === 'object' && Object.keys(d[k]).length);
    if (hasCustom) {
      try { fs.writeFileSync(path.join(DB_DIR, `templates.backup.${Date.now()}.json`), JSON.stringify(d, null, 2), 'utf8'); } catch {}
    }
    d = { __v: TPL_VERSION };
    writeDb(TEMPLATES_FILE, d);
  }
  return d;
}
function tplSlots() { return Array.from({ length: TPL_SLOT_COUNT }, (_, i) => String(i + 1)); }
function tplGet(kind, slot) {
  const k = kind === 'otp' ? 'otp' : 'fix';
  const sl = String(slot);
  const def = (TPL_DEFAULTS[k] && TPL_DEFAULTS[k][sl]) || TPL_DEFAULTS[k]['1'];
  const saved = (tplLoad()[k] || {})[sl] || {};
  return {
    label: typeof saved.label === 'string' && saved.label.trim() ? saved.label : def.label,
    subject: typeof saved.subject === 'string' && saved.subject.trim() ? saved.subject : def.subject,
    body: typeof saved.body === 'string' && saved.body.trim() ? saved.body : def.body,
  };
}
function tplSave(kind, slot, field, value, by) {
  const k = kind === 'otp' ? 'otp' : 'fix';
  const sl = String(slot);
  if (!tplSlots().includes(sl)) throw new Error('Slot tidak valid.');
  let v = String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!v) throw new Error('Teks tidak boleh kosong.');
  if (field === 'body') {
    if (v.length > 12000) throw new Error('Body terlalu panjang. Maksimal 12000 karakter.');
  } else if (field === 'subject') {
    v = v.replace(/\s+/g, ' ');
    if (v.length > 200) throw new Error('Subject terlalu panjang. Maksimal 200 karakter.');
  } else if (field === 'label') {
    v = v.replace(/\s+/g, ' ');
    if (v.length > 30) throw new Error('Label terlalu panjang. Maksimal 30 karakter.');
  } else {
    throw new Error('Field tidak valid.');
  }
  const db = tplLoad();
  if (!db[k]) db[k] = {};
  db[k][sl] = { ...(db[k][sl] || {}), [field]: v, updatedAt: Date.now(), updatedBy: by || null };
  writeDb(TEMPLATES_FILE, db);
  return v;
}
function tplReset(kind, slot) {
  const k = kind === 'otp' ? 'otp' : 'fix';
  const db = tplLoad();
  if (db[k]) delete db[k][String(slot)];
  writeDb(TEMPLATES_FILE, db);
}
function tplRender(text, nomor) {
  const number = String(nomor || '');
  const country = detectCountry(number.replace(/^\+/, '')).name;
  return String(text || '').replaceAll('${nomor}', number).replaceAll('{{nomor}}', number)
    .replaceAll('{{negara}}', country).replaceAll('{{waktu}}', nowId());
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 ** 2) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 ** 3) return `${(v / 1024 ** 2).toFixed(1)} MB`;
  return `${(v / 1024 ** 3).toFixed(2)} GB`;
}

function formatUptime(seconds) {
  let s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return [d ? `${d}h` : '', h ? `${h}j` : '', m ? `${m}m` : '', `${s}s`].filter(Boolean).join(' ');
}

let monitorCpuPrev = null;
function sampleCpuPercent() {
  try {
    const nowCpu = process.cpuUsage();
    const nowTime = process.hrtime.bigint();
    if (!monitorCpuPrev) {
      monitorCpuPrev = { user: nowCpu.user, system: nowCpu.system, time: nowTime };
      return 0;
    }
    const du = Math.max(0, nowCpu.user - monitorCpuPrev.user);
    const ds = Math.max(0, nowCpu.system - monitorCpuPrev.system);
    const dtMicros = Number(nowTime - monitorCpuPrev.time) / 1000;
    monitorCpuPrev = { user: nowCpu.user, system: nowCpu.system, time: nowTime };
    if (!dtMicros) return 0;
    return Math.min(999, ((du + ds) / dtMicros) * 100);
  } catch { return 0; }
}

function buildServerMonitorSnapshot() {
  const mem = process.memoryUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const jobs = [...fixLiveJobs.values()];
  const activeFix = jobs.filter(j => !j.finished);
  const cek = typeof cekbioLiveJobs !== 'undefined'
    ? cekbioLiveSnapshot()
    : { jobs: [], active: [], senderTotal: 0, senderOnline: 0 };
  const load = os.loadavg();
  return {
    timestamp: Date.now(),
    pid: process.pid,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    uptimeSec: process.uptime(),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    systemTotalBytes: totalMem,
    systemFreeBytes: freeMem,
    systemUsedPct: totalMem ? ((totalMem - freeMem) / totalMem) * 100 : 0,
    cpuPct: sampleCpuPercent(),
    load1m: Number(load?.[0] || 0),
    activeFixCount: activeFix.length,
    activeFixJobs: activeFix.map(j => ({
      nomor: j.nomor,
      uid: j.uid,
      progress: j.pct,
      status: j.text,
      elapsedMs: Date.now() - j.t0,
      smtp: j.smtpUser || null,
    })).slice(0, 10),
    pendingFixReplies: pendingFixReplies.size,
    activeCekbio: cek.active?.length || 0,
    cekbioQueue: typeof cekbioPending !== 'undefined' ? cekbioPending : 0,
    waSenderOnline: cek.senderOnline || 0,
    waSenderTotal: cek.senderTotal || 0,
    pendingPayments: typeof pendingPayments !== 'undefined' ? pendingPayments.size : 0,
    users: (() => { try { return readDb(USERS_FILE, []).length; } catch { return 0; } })(),
    smtpTotal: (() => { try { return getSmtps().length; } catch { return 0; } })(),
  };
}

let monitorSnapshotSavedAt = 0;
function persistServerMonitorSnapshot() {
  const runtime = buildServerMonitorSnapshot();
  // Jangan nulis ke disk tiap detik (dulu 2x/detik) : cukup tiap 30 detik.
  if (Date.now() - monitorSnapshotSavedAt >= 30000) {
    try {
      writeDb(MONITOR_FILE, { ...getMonitorDb(), runtime, lastUpdatedAt: runtime.timestamp });
      monitorSnapshotSavedAt = Date.now();
    } catch {}
  }
  return runtime;
}

const editMtState = new Set();
const editSubjectState = new Set();
const serverMonitorSessions = new Map();

function renderServerMonitorHtml(frame = 0) {
  const s = persistServerMonitorSnapshot();
  const load = Number(s.load1m || 0);
  const cpuCount = Math.max(1, os.cpus().length);
  const loadLabel = load > cpuCount * 0.9 ? '⚠️ Tinggi' : '🟢 Normal';
  const spin = CEKBIO_SPIN[frame % CEKBIO_SPIN.length];
  const ramPct = Math.round(s.systemUsedPct || 0);
  const cpuPct = Math.min(100, Math.round(s.cpuPct || 0));
  const fixRows = (s.activeFixJobs || []).map(j => {
    const p = Math.max(0, Math.min(100, Math.round(j.progress || 0)));
    return `📱 <code>${esc(sensorPhone(j.nomor || '-'))}</code> · <b>${p}%</b>\n<code>${monBar(p, 10)}</code> ${esc(j.status || 'Memproses')} · ${fmtDur(j.elapsedMs || 0)}`;
  }).join('\n');
  const watchCount = (() => { try { return fwList(0, true).length; } catch { return 0; } })();
  return [
    `${spin} 📡 <b>REALTIME SERVER MONITOR</b>`,
    `🤖 <b>${esc(BOT_USERNAME || BOT_USERNAME_STATIC)}</b> · 🟢 Uptime <b>${esc(formatUptime(s.uptimeSec))}</b>`,
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
    `💾 RAM  <code>${monBar(ramPct)}</code> <b>${ramPct}%</b> · ${formatBytes(s.systemFreeBytes)} free`,
    `⚙️ CPU  <code>${monBar(cpuPct)}</code> <b>${s.cpuPct.toFixed(1)}%</b>`,
    `📈 Load <b>${load.toFixed(2)}</b>/${cpuCount} core ${loadLabel}`,
    `🧠 Node RSS <b>${formatBytes(s.rssBytes)}</b> · 🆔 <code>${s.pid}</code>`,
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
    `🟢 WA Sender <b>${s.waSenderOnline}/${s.waSenderTotal}</b> online`,
    `👥 Users <b>${s.users}</b> · 📧 SMTP <b>${s.smtpTotal}</b> · 💳 Pending <b>${s.pendingPayments}</b>`,
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
    `⚡ <b>FIX AKTIF: ${s.activeFixCount}</b>`,
    fixRows || '  tidak ada job Fix aktif  ',
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
    `🔍 Cek Bio <b>${s.activeCekbio}</b> aktif · Queue <b>${s.cekbioQueue}</b>`,
    `📬 Reply IMAP <b>${s.pendingFixReplies}</b> watcher · 📡 Pantau nomor <b>${watchCount}</b>`,
    `⏱ ${nowId()}`,
  ].join('\n');
}

function monBar(pct, width = 12) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const f = Math.round((p / 100) * width);
  return '█'.repeat(f) + '░'.repeat(width - f);
}

function getStoredMonitorMessages() {
  const d = getMonitorDb();
  return d && d.activeMonitors && typeof d.activeMonitors === 'object' ? d.activeMonitors : {};
}

function storeMonitorMessage(chatId, messageId) {
  const d = getMonitorDb();
  const activeMonitors = getStoredMonitorMessages();
  activeMonitors[String(chatId)] = { messageId, updatedAt: Date.now() };
  writeDb(MONITOR_FILE, { ...d, activeMonitors, lastUpdatedAt: Date.now() });
}

function clearStoredMonitorMessage(chatId) {
  try {
    const d = getMonitorDb();
    const activeMonitors = getStoredMonitorMessages();
    delete activeMonitors[String(chatId)];
    writeDb(MONITOR_FILE, { ...d, activeMonitors, lastUpdatedAt: Date.now() });
  } catch {}
}

async function deleteStoredMonitorMessage(chatId) {
  try {
    const old = getStoredMonitorMessages()[String(chatId)];
    if (old?.messageId) await rawTelegramDeleteMessage(chatId, old.messageId);
    clearStoredMonitorMessage(chatId);
  } catch {}
}

const MONITOR_AUTOSTOP_MS = 15 * 60 * 1000;
const monitorKeyboard = () => ({ inline_keyboard: [[btn('⏹ Tutup Monitor', 'server_monitor_stop', 'danger')]] });

async function stopServerMonitor(chatId, deleteMessage = false) {
  const session = serverMonitorSessions.get(chatId);
  if (!session) {
    if (deleteMessage) await deleteStoredMonitorMessage(chatId);
    return false;
  }
  serverMonitorSessions.delete(chatId);
  clearTimeout(session.timeoutId);
  try { await session.ticker.stop(); } catch {}
  if (deleteMessage && session.messageId) {
    try { await rawTelegramDeleteMessage(chatId, session.messageId); } catch {}
  }
  clearStoredMonitorMessage(chatId);
  return true;
}


async function startServerMonitor(ctx) {
  if (!isAdmin(ctx.from.id)) return;
  const chatId = ctx.chat.id;

  await stopServerMonitor(chatId, true);
  await deleteStoredMonitorMessage(chatId);

  const sent = await sendRichTG(chatId,
    `📡 <b>MONITOR SERVER AKTIF</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🔴 LIVE : panel bergerak tiap detik di bawah pesan ini.\n⏳ Otomatis berhenti dalam ${Math.round(MONITOR_AUTOSTOP_MS / 60000)} menit.`,
    { parse_mode: 'HTML', reply_markup: monitorKeyboard(), loadingText: 'Memuat Data' }
  );

  const st = { t0: Date.now(), finished: false };
  const ticker = startProgressTicker(chatId, st, (_s, frame) => renderServerMonitorHtml(frame));
  const session = { chatId, messageId: sent?.message_id ?? null, ticker, timeoutId: null };
  session.timeoutId = setTimeout(async () => {
    const mid = session.messageId;
    if (!(await stopServerMonitor(chatId, false))) return;
    try {
      if (mid) await sendRichTelegramEditMessage(chatId, mid, null,
        `📡 <b>MONITOR DIHENTIKAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏹ Berhenti otomatis setelah ${Math.round(MONITOR_AUTOSTOP_MS / 60000)} menit.\nKetik /monitor untuk menyalakan lagi.`,
        { parse_mode: 'HTML' });
    } catch {}
  }, MONITOR_AUTOSTOP_MS);
  serverMonitorSessions.set(chatId, session);
  if (session.messageId) storeMonitorMessage(chatId, session.messageId);
}

async function restartBotSoon(reason = 'setting updated') {
  if (String(process.env.DISABLE_SELF_RESTART || '') === '1') return false;
  const script = process.argv[1];
  if (!script) return false;
  setTimeout(() => {
    try {
      try { bot.stop(reason); } catch {}
      const child = spawn(process.execPath, [script, ...process.argv.slice(2)], {
        detached: true,
        stdio: 'ignore',
        cwd: process.cwd(),
        env: { ...process.env, SUPUS_RESTART: '1' },
      });
      child.unref();
      setTimeout(() => process.exit(0), 250);
    } catch (e) {
      console.error('[RESTART] gagal:', e?.message || e);
    }
  }, 1200);
  console.log(`[RESTART] dijadwalkan: ${reason}`);
  return true;
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function rupiah(n) { return `Rp ${Number(n).toLocaleString('id-ID')}`; }
function nowId() { return new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }); }
function btn(text, data, style = 'primary') { return { text: cleanLabel(text), callback_data: data, style }; }
function btnUrl(text, url, style = 'primary') { return { text: cleanLabel(text), url, style }; }


// ═══════════════════════════════════════════════════════════════════
//  RICH MESSAGE SYSTEM : merged from the second index.js
//  Mekanisme: rich-message draft/loading → delay → rich message.
//  Semua output teks melalui helper ini; fallback ke Bot API biasa.
// ═══════════════════════════════════════════════════════════════════
// Timeout draft dinaikkan dari 3 detik: endpoint rich Telegram sering lebih lambat dari itu, dan satu draft yang
// "timeout" membuat ticker pindah ke mode fallback (pesan progress ganda).
const RICH_MESSAGE_TIMEOUT_MS = Number(process.env.RICH_MESSAGE_TIMEOUT_MS || 8000);
const RICH_SEND_TIMEOUT_MS = Number(process.env.RICH_SEND_TIMEOUT_MS || 25000);
const RICH_MESSAGE = APP_CFG.RICH_MESSAGE !== false; // false = tampilan normal (bukan Rich Message API)
const RICH_EDIT_IN_PLACE = APP_CFG.RICH_EDIT_IN_PLACE !== false;   // edit pesan rich di tempat (tanpa kirim ulang)
const RICH_DYNAMIC_NATIVE = APP_CFG.RICH_DYNAMIC_NATIVE !== false; // gambar per-order dikirim sebagai foto biasa (tanpa catbox)

// Koneksi keep-alive ke api.telegram.org: tidak handshake TLS ulang di setiap panggilan rich.
const tgHttp = axios.create({
  httpsAgent: new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 32, timeout: 20000 }),
});


const RICH_NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT']);
async function richPost(method, payload, { timeout = RICH_SEND_TIMEOUT_MS, retries = 2, idempotent = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await tgHttp.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, payload, {
        timeout, validateStatus: () => true,
      });
      if (res.data?.ok || attempt >= retries) return res;
      const code = Number(res.data?.error_code || res.status);
      if (code === 429) {
        await richDelay(Math.min(Number(res.data?.parameters?.retry_after) || 2, 6) * 1000);
        continue;
      }
      if (code >= 502 && code <= 504) { await richDelay(700 * (attempt + 1)); continue; }
      return res;
    } catch (e) {
      const timedOut = e?.code === 'ECONNABORTED' || /timeout/i.test(String(e?.message || ''));
      const notSent = RICH_NOT_SENT_CODES.has(e?.code) || (e?.code === 'ECONNRESET' && e?.request?.reusedSocket);
      const retryable = notSent || (idempotent && (timedOut || e?.code === 'ECONNRESET' || e?.code === 'ERR_NETWORK'));
      if (attempt >= retries || !retryable) throw e;
      await richDelay(500 * (attempt + 1));
    }
  }
}
let richDraftTransportDisabled = false;
const richMessageRegistry = new Map();

// Simpan method asli Telegraf supaya fallback tidak masuk loop rich.
const rawTelegramSendMessage = bot.telegram.sendMessage.bind(bot.telegram);
const rawTelegramSendPhoto = bot.telegram.sendPhoto.bind(bot.telegram);
const rawTelegramEditMessageText = bot.telegram.editMessageText.bind(bot.telegram);
const rawTelegramDeleteMessage = bot.telegram.deleteMessage.bind(bot.telegram);

function richDelay(ms = 1000) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function escapeHtmlRich(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripRichTags(html = '') {
  return cleanText(String(html || ''))
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*hr\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToPlain(html = '') {
  return cleanText(String(html || ''))
    .replace(/<hr\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(h[1-6]|table|tr|th|td|caption|figure|details|summary|aside|footer|mark|time|blockquote|pre|br|img|code|b|strong|i|em|u|s|tg-emoji|a)[^>]*>/gi, (m) => {
      const t = m.toLowerCase();
      if (t.startsWith('</')) {
        if (t.startsWith('</tr') || t.startsWith('</table') || t.startsWith('</h')) return '\n';
        if (t.startsWith('</td') || t.startsWith('</th')) return ' | ';
        if (t.startsWith('</footer') || t.startsWith('</caption')) return '\n';
        return '';
      }
      if (t.startsWith('<br')) return '\n';
      return '';
    })
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+\|/g, ' | ')
    .replace(/\|\s*\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const RICH_ALLOWED_TAG_RE = /<\/?(?:b|strong|i|em|u|s|code|pre|a|blockquote|tg-spoiler|br|hr|h[1-6]|table|tr|td|th|tbody|thead|tfoot|footer|mark|small|del|ins|img)(?:\s[^>]*)?>/i;

function normalizeRichHtml(value = '') {
  let html = cleanText(String(value ?? '')).trim();
  if (!html) html = '…';

  // Teks biasa yang mengandung <id>, <pakasir>, dsb. jangan dianggap tag HTML.
  if (!RICH_ALLOWED_TAG_RE.test(html)) {
    html = escapeHtmlRich(html);
  } else {
    // Tetap aman untuk karakter ampersand mentah pada teks yang sudah ber-HTML.
    html = html.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  // Rich table style seperti index.js kedua. Kalau sudah punya table, jangan bungkus lagi.
  if (/<table\b/i.test(html)) return html.replace(/\n/g, '<br/>');

  // <blockquote> lebih cocok menjadi isi cell daripada bersarang di luar tabel.
  html = html.replace(/<blockquote(?:\s[^>]*)?>/gi, '').replace(/<\/blockquote>/gi, '');

  // Judul (baris pertama berisi <b>...</b>, mis. "🚀 <b>SUCCESS BANDING!</b>")
  // dirender DI LUAR table : biar gak ikut ke-kotak-in kayak isi body semua.
  // Baris pemisah (▬▬▬/═══/dst) yang nempel persis di bawah judul dibuang.
  const lines = html.split('\n');
  let titleHtml = '';
  let bodyLines = lines;

  if (lines.length > 1 && /<b>/i.test(lines[0])) {
    titleHtml = lines[0].trim();
    bodyLines = lines.slice(1);
    if (bodyLines[0] && /^[▬═━─—\-]{3,}$/.test(bodyLines[0].trim())) {
      bodyLines = bodyLines.slice(1);
    }
  }

  const bodyHtml = bodyLines.join('<br/>').trim() || '…';
  const tableHtml = `<table border="1"><tr><td>${bodyHtml}</td></tr></table>`;

  // Judul nempel LANGSUNG ke table, tanpa <br/>/enter di antaranya. <table>
  // tetap elemen block jadi otomatis pindah baris sendiri : gak perlu enter
  // manual, tapi juga gak bakal jadi sejajar/nempel satu baris sama judul.
  return titleHtml ? `${titleHtml}${tableHtml}` : tableHtml;
}

function richDraftId() {
  return (Date.now() + Math.floor(Math.random() * 1000)) % 2147483647 || 1;
}

function getRichDraftDelay() {
  const n = Number(process.env.RICH_DRAFT_DELAY_MS ?? getSettings()?.draft_loading_delay_ms ?? 1000);
  const value = Number.isFinite(n) ? n : 1000;
  return Math.max(800, Math.min(1000, value));
}

function inferRichLoadingText(text = '') {
  const raw = String(text || '').toLowerCase();
  if (/owner|admin/.test(raw) && /menu|panel/.test(raw)) return 'Memuat Menu Owner';
  if (/backup/.test(raw)) return 'Memuat Backup';
  if (/broadcast/.test(raw)) return 'Memuat Broadcast';
  if (/invoice|pembayaran|transfer|harga/.test(raw)) return 'Memuat Invoice';
  if (/katalog|role|produk|murbug|member|reseller|partner|owner|panel/.test(raw)) return 'Memuat Menu Produk';
  if (/chat owner|chat_owner|balasan|pesan/.test(raw)) return 'Memuat Chat';
  if (/statistik|struk|pembelian|riwayat|order/.test(raw)) return 'Memuat Data';
  if (/referral|undang|saldo reward/.test(raw)) return 'Memuat Referral';
  if (/profil|profile|akun/.test(raw)) return 'Memuat Profil';
  if (/dashboard|menu utama|welcome|selamat datang/.test(raw)) return 'Memuat Dashboard';
  return 'Memuat Menu Produk';
}

function richRegistryKey(chatId, messageId) {
  return `${chatId}:${messageId}`;
}

function rememberRichMessage(result, chatId) {
  try {
    if (result?.message_id != null && chatId != null) {
      richMessageRegistry.set(richRegistryKey(chatId, result.message_id), true);
    }
  } catch {}
  return result;
}

function isRichRegistered(chatId, messageId) {
  return richMessageRegistry.has(richRegistryKey(chatId, messageId));
}

async function sendRichMessageDraft(chatId, draftText = 'Memuat tampilan...') {
  if (!chatId || richDraftTransportDisabled) return null;

  const cleanText = String(stripRichTags(draftText) || draftText || 'Memuat tampilan...')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Memuat tampilan...';

  try {
    const res = await richPost('sendRichMessageDraft', {
      chat_id: chatId,
      draft_id: richDraftId(),
      rich_message: {
        html: `<tg-thinking>${escapeHtmlRich(cleanText)}</tg-thinking>`
      }
    }, { timeout: RICH_MESSAGE_TIMEOUT_MS, retries: 1, idempotent: true });

    if (!res.data?.ok) {
      const desc = String(res.data?.description || '');
      if (/method not found|not found|unsupported|unknown method/i.test(desc)) {
        richDraftTransportDisabled = true;
        console.log('[RICH DRAFT] Endpoint tidak didukung : fallback ke loading manual');
      }
      return null;
    }
    return res.data.result;
  } catch {
    return null;
  }
}

async function sendRichMessageDraftSafe(chatId, loadingText = 'Memuat Menu Produk') {
  try {
    const inferred = inferRichLoadingText(String(loadingText || ''));
    const safeText = String(inferred || loadingText || 'Memuat Menu Produk')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'Memuat Menu Produk';
    if (!chatId || !safeText) return null;
    return await sendRichMessageDraft(chatId, safeText);
  } catch {
    return null;
  }
}

async function manualLoadingMessage(chatId, loadingText) {
  try {
    const label = escapeHtmlRich(inferRichLoadingText(loadingText));
    const msg = await rawTelegramSendMessage(
      chatId,
      `<b>⏳ ${label}...</b>`,
      { parse_mode: 'HTML' }
    );
    return msg;
  } catch {
    return null;
  }
}

async function withLoadingRich(chatId, html, options = {}, runner) {
  if (options?.__skipDraft) return runner();

  const hint = options?.loadingText || inferRichLoadingText(htmlToPlain(html));
  let manualLoading = null;

  try {
    const draft = await sendRichMessageDraftSafe(chatId, hint);
    await richDelay(getRichDraftDelay());
    if (!draft) manualLoading = await manualLoadingMessage(chatId, hint);
  } catch {}

  try {
    return await runner();
  } finally {
    if (manualLoading?.message_id) {
      try { await rawTelegramDeleteMessage(chatId, manualLoading.message_id); } catch {}
    }
  }
}

function pickRichOptions(options = {}) {
  const out = {};
  if (options?.reply_markup) out.reply_markup = options.reply_markup;
  if (options?.disable_web_page_preview) out.disable_web_page_preview = true;
  if (options?.reply_parameters) out.reply_parameters = options.reply_parameters;
  if (options?.message_thread_id != null) out.message_thread_id = options.message_thread_id;
  if (options?.protect_content) out.protect_content = true;
  if (options?.allow_sending_without_reply) out.allow_sending_without_reply = true;
  return out;
}

async function sendRichTG(chatId, html, options = {}) {
  if (!RICH_MESSAGE) {
    const richHtml = normalizeRichHtml(html);
    try {
      return await rawTelegramSendMessage(chatId, richHtml, { parse_mode: 'HTML', ...pickRichOptions(options) });
    } catch {
      try { return await rawTelegramSendMessage(chatId, htmlToPlain(html) || '…', pickRichOptions(options)); }
      catch { return null; }
    }
  }
  return withLoadingRich(chatId, html, options, async () => {
    const richHtml = normalizeRichHtml(html);
    const payload = {
      chat_id: chatId,
      rich_message: { html: richHtml },
      ...pickRichOptions(options),
    };

    try {
      const res = await richPost('sendRichMessage', payload, { timeout: RICH_SEND_TIMEOUT_MS, retries: 2, idempotent: false });

      if (res.data?.ok) return rememberRichMessage(res.data.result, chatId);
      throw new Error(res.data?.description || 'sendRichMessage failed');
    } catch (e) {
      try {
        const plain = htmlToPlain(html) || '…';
        const rawOpts = pickRichOptions(options);
        const result = await rawTelegramSendMessage(chatId, plain, rawOpts);
        return rememberRichMessage(result, chatId);
      } catch (e2) {
        return null;
      }
    }
  });
}

// ───────── Upload gambar untuk <img> di rich message ─────────
// Gambar yang sama (QRIS, banner broadcast) cukup di-upload SEKALI: hasilnya disimpan per isi file (sha256)
// di database/rich_img_cache.json. Upload yang sedang berjalan dipakai bersama, dan kalau semua host
// gagal, upload dihentikan sementara 2 menit supaya tidak menahan setiap pesan.
const RICH_IMG_CACHE_FILE = path.join(DB_DIR, 'rich_img_cache.json');
const RICH_IMG_HOSTS = [
  { name: 'catbox',    url: 'https://catbox.moe/user/api.php', fields: { reqtype: 'fileupload' }, timeout: 10000, ttl: 60 * 86400000 },
  { name: 'litterbox', url: 'https://litterbox.catbox.moe/resources/internals/api.php', fields: { reqtype: 'fileupload', time: '72h' }, timeout: 10000, ttl: 70 * 3600000 },
];
let richImgCache = null;
let richImgSaveTimer = null;
let richImgDownUntil = 0;
const richImgInflight = new Map();

function richImgCacheGet(hash) {
  if (!richImgCache) {
    try { richImgCache = JSON.parse(fs.readFileSync(RICH_IMG_CACHE_FILE, 'utf8')) || {}; } catch { richImgCache = {}; }
  }
  const e = richImgCache[hash];
  if (!e) return null;
  if (e.exp && e.exp < Date.now()) { delete richImgCache[hash]; return null; }
  return e.url;
}

function richImgCacheSet(hash, url, ttl) {
  richImgCacheGet(hash);
  richImgCache[hash] = { url, at: Date.now(), exp: ttl ? Date.now() + ttl : 0 };
  const keys = Object.keys(richImgCache);
  if (keys.length > 300) keys.sort((x, y) => richImgCache[x].at - richImgCache[y].at).slice(0, keys.length - 300).forEach(k => delete richImgCache[k]);
  clearTimeout(richImgSaveTimer);
  richImgSaveTimer = setTimeout(() => {
    try { fs.writeFileSync(RICH_IMG_CACHE_FILE, JSON.stringify(richImgCache), 'utf8'); } catch {}
  }, 1000);
  richImgSaveTimer.unref?.();
}

function sniffImageName(buf) {
  if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image.png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image.webp';
  if (buf.length > 3 && buf.toString('ascii', 0, 3) === 'GIF') return 'image.gif';
  return 'image.jpg';
}

let richFormDataCtor;
async function buildRichUploadForm(fields, buffer, filename) {
  if (richFormDataCtor === undefined) {
    try { const mod = await import('form-data'); richFormDataCtor = mod.default || mod; } catch { richFormDataCtor = null; }
  }
  if (richFormDataCtor) {
    const f = new richFormDataCtor();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    f.append('fileToUpload', buffer, filename);
    return { body: f, headers: f.getHeaders() };
  }
  const f = new globalThis.FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append('fileToUpload', new Blob([buffer]), filename);
  return { body: f, headers: {} };
}

async function uploadRichImageToHost(host, buffer, filename) {
  const { body, headers } = await buildRichUploadForm(host.fields, buffer, filename);
  const res = await axios.post(host.url, body, {
    headers, timeout: host.timeout, maxBodyLength: Infinity, maxContentLength: 1024 * 1024,
    responseType: 'text', transformResponse: [(d) => d],
  });
  const url = String(res.data || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url)) throw new Error(`respon tidak valid: ${url.slice(0, 60)}`);
  return url;
}

// softDeadlineMs > 0: kalau belum selesai dalam waktu itu, kembalikan null (pemanggil kirim foto biasa),
// sementara upload tetap lanjut di latar belakang dan hasilnya masuk cache untuk pengiriman berikutnya.
async function uploadRichImageToCatbox(photoInput, { softDeadlineMs = 0 } = {}) {
  try {
    let buffer = null;
    if (Buffer.isBuffer(photoInput)) {
      buffer = photoInput;
    } else if (photoInput?.source && Buffer.isBuffer(photoInput.source)) {
      buffer = photoInput.source;
    } else if (typeof photoInput === 'string') {
      if (/^https?:\/\//i.test(photoInput)) return photoInput;
      if (fs.existsSync(photoInput)) {
        buffer = fs.readFileSync(photoInput);
      } else {
        try {
          const link = await bot.telegram.getFileLink(photoInput);
          const response = await axios.get(link, { responseType: 'arraybuffer', timeout: 20000 });
          buffer = Buffer.from(response.data);
        } catch {}
      }
    }
    if (!buffer || !buffer.length) return null;

    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const cached = richImgCacheGet(hash);
    if (cached) return cached;
    if (Date.now() < richImgDownUntil) return null;

    let job = richImgInflight.get(hash);
    if (!job) {
      job = (async () => {
        const filename = sniffImageName(buffer);
        for (const host of RICH_IMG_HOSTS) {
          try {
            const url = await uploadRichImageToHost(host, buffer, filename);
            richImgCacheSet(hash, url, host.ttl);
            richImgDownUntil = 0;
            return url;
          } catch (e) {
            console.error(`[RICH PHOTO] upload ${host.name} gagal:`, e?.message || e);
          }
        }
        richImgDownUntil = Date.now() + 2 * 60 * 1000;
        console.error('[RICH PHOTO] semua host upload gagal, upload dijeda 2 menit (gambar dikirim sebagai foto biasa)');
        return null;
      })().finally(() => richImgInflight.delete(hash));
      richImgInflight.set(hash, job);
    }
    if (!softDeadlineMs) return await job;
    return await Promise.race([job, new Promise(r => { const t = setTimeout(() => r(null), softDeadlineMs); t.unref?.(); })]);
  } catch (e) {
    console.error('[RICH PHOTO] upload err:', e?.message || e);
    return null;
  }
}

// Panaskan cache di latar belakang (dipakai untuk gambar tetap seperti QRIS), supaya pembeli pertama tidak menunggu upload.
function warmRichImage(file) {
  try {
    if (!file || !fs.existsSync(file)) return;
    const t = setTimeout(() => { uploadRichImageToCatbox(file).catch(() => {}); }, 4000);
    t.unref?.();
  } catch {}
}

// Caption foto biasa: hanya tag yang didukung Telegram, dan harus <= 1024 karakter.
function nativeCaptionHtml(html = '') {
  return cleanText(String(html || ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?!(?:b|strong|i|em|u|s|code|pre|a|blockquote|tg-spoiler|tg-emoji)\b)[a-z][^>]*>/gi, '')
    .trim();
}

async function sendNativePhotoWithCaption(chatId, photoInput, html, options = {}) {
  const extra = {};
  if (options.reply_markup) extra.reply_markup = options.reply_markup;
  if (options.reply_parameters) extra.reply_parameters = options.reply_parameters;
  if (options.message_thread_id != null) extra.message_thread_id = options.message_thread_id;
  const cap = nativeCaptionHtml(html);
  if (cap && cap.length <= 1000) {
    try { return await rawTelegramSendPhoto(chatId, photoInput, { ...extra, caption: cap, parse_mode: 'HTML' }); } catch {}
    try { return await rawTelegramSendPhoto(chatId, photoInput, { ...extra, caption: stripRichTags(cap).slice(0, 1000) }); } catch {}
  }
  // Caption kepanjangan (atau gagal): foto dulu, teksnya menyusul sebagai pesan rich
  const photoMsg = await rawTelegramSendPhoto(chatId, photoInput, {});
  if (cap) { try { await sendRichTG(chatId, html, { ...options, __skipDraft: true }); } catch {} }
  return photoMsg;
}

async function sendRichPhoto(chatId, photoInput, html = '', options = {}) {
  if (!RICH_MESSAGE) return sendNativePhotoWithCaption(chatId, photoInput, html || options.caption || '', options);
  if (!options.__skipDraft) {
    try {
      const hint = options.loadingText || inferRichLoadingText(htmlToPlain(html));
      const draft = await sendRichMessageDraftSafe(chatId, hint);
      await richDelay(getRichDraftDelay());
      if (!draft) {
        const loading = await manualLoadingMessage(chatId, hint);
        if (loading?.message_id) options.__manualLoadingId = loading.message_id;
      }
    } catch {}
  }

  let photoUrl = null;
  const input = photoInput?.source !== undefined ? photoInput.source : photoInput;
  // Gambar per-order (QR pembayaran, struk) tidak bisa di-cache, jadi langsung dikirim sebagai foto biasa.
  const forceNative = options.__native === true && RICH_DYNAMIC_NATIVE;

  if (typeof input === 'string' && /^https?:\/\//i.test(input)) {
    photoUrl = input;
  } else if (!forceNative) {
    photoUrl = await uploadRichImageToCatbox(input, { softDeadlineMs: 6000 });
  }

  try {
    if (photoUrl) {
      const imageHtml = `<img src="${escapeHtmlRich(photoUrl)}"/>\n${normalizeRichHtml(html || '')}`;
      const result = await sendRichTG(chatId, imageHtml, { ...options, __skipDraft: true });
      return result;
    }

    return await sendNativePhotoWithCaption(chatId, photoInput, html || options.caption || '', options);
  } finally {
    if (options.__manualLoadingId) {
      try { await rawTelegramDeleteMessage(chatId, options.__manualLoadingId); } catch {}
    }
  }
}

async function sendRichTelegramMessage(chatId, text, options = {}) {
  // Broadcast berbasis Telegram entities harus mempertahankan entities asli.
  // Untuk broadcast/copy-message, fallback raw lebih aman daripada merusak formatting.
  if (options?.entities) {
    return rawTelegramSendMessage(chatId, text, options);
  }
  return sendRichTG(chatId, text, { ...options, __skipDraft: true });
}

async function sendRichTelegramPhoto(chatId, photo, options = {}) {
  return sendRichPhoto(chatId, photo, options.caption || '', { ...options, __skipDraft: true });
}

// Edit pesan rich di tempat (editMessageText dengan rich_message, lalu editMessageRichText), seperti script
// referensi. Kalau Telegram menolak 3x berturut-turut, dimatikan 10 menit dan kembali ke kirim-ulang.
const richEditState = { method: null, failStreak: 0, disabledUntil: 0 };

async function editRichInPlace(chatId, messageId, text, options = {}) {
  if (!RICH_EDIT_IN_PLACE || Date.now() < richEditState.disabledUntil) return null;
  const payload = { chat_id: chatId, message_id: messageId, rich_message: { html: normalizeRichHtml(text) } };
  if (options?.reply_markup) payload.reply_markup = options.reply_markup;
  const methods = richEditState.method ? [richEditState.method] : ['editMessageText', 'editMessageRichText'];
  for (const method of methods) {
    try {
      const res = await richPost(method, payload, { timeout: 12000, retries: 1, idempotent: true });
      if (res.data?.ok) {
        richEditState.method = method;
        richEditState.failStreak = 0;
        const r = res.data.result && typeof res.data.result === 'object' ? res.data.result : { message_id: messageId, chat: { id: chatId } };
        return rememberRichMessage(r, chatId);
      }
      if (/message is not modified/i.test(String(res.data?.description || ''))) {
        richEditState.failStreak = 0;
        return { message_id: messageId, chat: { id: chatId } };
      }
    } catch {}
  }
  if (++richEditState.failStreak >= 3) {
    richEditState.failStreak = 0;
    richEditState.method = null;
    richEditState.disabledUntil = Date.now() + 10 * 60 * 1000;
    console.log('[RICH EDIT] edit di tempat ditolak Telegram, pakai kirim-ulang selama 10 menit');
  }
  return null;
}

async function sendRichTelegramEditMessage(chatId, messageId, inlineMessageId, text, options = {}) {
  if (!RICH_MESSAGE) {
    const richHtml = normalizeRichHtml(text);
    try {
      return await rawTelegramEditMessageText(chatId, messageId, inlineMessageId, richHtml, { parse_mode: 'HTML', ...pickRichOptions(options) });
    } catch {
      try { return await rawTelegramEditMessageText(chatId, messageId, inlineMessageId, htmlToPlain(text) || '…', pickRichOptions(options)); }
      catch { return null; }
    }
  }
  if (chatId != null && messageId != null && isRichRegistered(chatId, messageId)) {
    const edited = await editRichInPlace(chatId, messageId, text, options);
    if (edited) return edited;
    // Cadangan: pesan rich baru lalu pesan lama dihapus
    try {
      const result = await sendRichTG(chatId, text, { ...options, __skipDraft: true });
      try { await rawTelegramDeleteMessage(chatId, messageId); } catch {}
      return result;
    } catch {}
  }
  return rawTelegramEditMessageText(chatId, messageId, inlineMessageId, text, options);
}

// ═══════════════════════════════════════════════════════════════════
//  Telegraf context adapter : ctx.reply/ctx.replyWithPhoto/ctx.editMessageText
//  otomatis menjadi rich message tanpa mengubah handler lama.
// ═══════════════════════════════════════════════════════════════════
// Alert / toast tombol ikut dibersihkan dari emoji dekoratif
bot.use((ctx, next) => {
  const orig = ctx.answerCbQuery;
  if (typeof orig === 'function') ctx.answerCbQuery = (text, extra) => orig.call(ctx, typeof text === 'string' ? cleanText(text) : text, extra);
  return next();
});

bot.use(async (ctx, next) => {
  const rawReply = typeof ctx.reply === 'function' ? ctx.reply.bind(ctx) : null;
  const rawReplyWithPhoto = typeof ctx.replyWithPhoto === 'function' ? ctx.replyWithPhoto.bind(ctx) : null;
  const rawEditMessageText = typeof ctx.editMessageText === 'function' ? ctx.editMessageText.bind(ctx) : null;

  if (ctx.chat?.id != null) {
    ctx.reply = async (text, extra = {}) => {
      return sendRichTG(ctx.chat.id, text, extra);
    };

    ctx.replyWithPhoto = async (photo, extra = {}) => {
      return sendRichPhoto(ctx.chat.id, photo, extra.caption || '', extra);
    };

    ctx.editMessageText = async (text, extra = {}) => {
      const msg = ctx.callbackQuery?.message || ctx.editedMessage || ctx.message;
      const chatId = msg?.chat?.id ?? ctx.chat?.id;
      const messageId = msg?.message_id;
      if (chatId != null && messageId != null && isRichRegistered(chatId, messageId)) {
        return sendRichTG(chatId, text, { ...extra, __skipDraft: true })
          .then(async result => {
            try { await rawTelegramDeleteMessage(chatId, messageId); } catch {}
            return result;
          });
      }
      if (rawEditMessageText) return rawEditMessageText(text, extra);
      return sendRichTG(chatId, text, { ...extra, __skipDraft: true });
    };
  }

  try {
    await next();
  } finally {
    // Context object hanya hidup untuk update ini; method wrapper tidak perlu dipulihkan.
    void rawReply;
    void rawReplyWithPhoto;
  }
});

// Direct Telegram API calls in the original first file are transparently upgraded.
// eslint-disable-next-line no-func-assign
bot.telegram.sendMessage = sendRichTelegramMessage;
// eslint-disable-next-line no-func-assign
bot.telegram.sendPhoto = sendRichTelegramPhoto;
// eslint-disable-next-line no-func-assign
bot.telegram.editMessageText = sendRichTelegramEditMessage;

// ═══════════════════════════════════════════
//  COUNTRY DETECTION
// ═══════════════════════════════════════════
const COUNTRY_MAP = [
  { prefix: '62',  flag: '🇮🇩', name: 'Indonesia' },
  { prefix: '1',   flag: '🇺🇸', name: 'USA / Canada' },
  { prefix: '44',  flag: '🇬🇧', name: 'United Kingdom' },
  { prefix: '61',  flag: '🇦🇺', name: 'Australia' },
  { prefix: '64',  flag: '🇳🇿', name: 'New Zealand' },
  { prefix: '65',  flag: '🇸🇬', name: 'Singapore' },
  { prefix: '60',  flag: '🇲🇾', name: 'Malaysia' },
  { prefix: '66',  flag: '🇹🇭', name: 'Thailand' },
  { prefix: '84',  flag: '🇻🇳', name: 'Vietnam' },
  { prefix: '63',  flag: '🇵🇭', name: 'Philippines' },
  { prefix: '95',  flag: '🇲🇲', name: 'Myanmar' },
  { prefix: '855', flag: '🇰🇭', name: 'Cambodia' },
  { prefix: '856', flag: '🇱🇦', name: 'Laos' },
  { prefix: '673', flag: '🇧🇳', name: 'Brunei' },
  { prefix: '670', flag: '🇹🇱', name: 'Timor-Leste' },
  { prefix: '81',  flag: '🇯🇵', name: 'Japan' },
  { prefix: '82',  flag: '🇰🇷', name: 'South Korea' },
  { prefix: '86',  flag: '🇨🇳', name: 'China' },
  { prefix: '886', flag: '🇹🇼', name: 'Taiwan' },
  { prefix: '852', flag: '🇭🇰', name: 'Hong Kong' },
  { prefix: '853', flag: '🇲🇴', name: 'Macau' },
  { prefix: '976', flag: '🇲🇳', name: 'Mongolia' },
  { prefix: '91',  flag: '🇮🇳', name: 'India' },
  { prefix: '92',  flag: '🇵🇰', name: 'Pakistan' },
  { prefix: '880', flag: '🇧🇩', name: 'Bangladesh' },
  { prefix: '94',  flag: '🇱🇰', name: 'Sri Lanka' },
  { prefix: '977', flag: '🇳🇵', name: 'Nepal' },
  { prefix: '975', flag: '🇧🇹', name: 'Bhutan' },
  { prefix: '960', flag: '🇲🇻', name: 'Maldives' },
  { prefix: '93',  flag: '🇦🇫', name: 'Afghanistan' },
  { prefix: '7',   flag: '🇷🇺', name: 'Russia' },
  { prefix: '380', flag: '🇺🇦', name: 'Ukraine' },
  { prefix: '375', flag: '🇧🇾', name: 'Belarus' },
  { prefix: '374', flag: '🇦🇲', name: 'Armenia' },
  { prefix: '994', flag: '🇦🇿', name: 'Azerbaijan' },
  { prefix: '995', flag: '🇬🇪', name: 'Georgia' },
  { prefix: '996', flag: '🇰🇬', name: 'Kyrgyzstan' },
  { prefix: '998', flag: '🇺🇿', name: 'Uzbekistan' },
  { prefix: '992', flag: '🇹🇯', name: 'Tajikistan' },
  { prefix: '993', flag: '🇹🇲', name: 'Turkmenistan' },
  { prefix: '7',   flag: '🇰🇿', name: 'Kazakhstan' },
  { prefix: '49',  flag: '🇩🇪', name: 'Germany' },
  { prefix: '33',  flag: '🇫🇷', name: 'France' },
  { prefix: '39',  flag: '🇮🇹', name: 'Italy' },
  { prefix: '34',  flag: '🇪🇸', name: 'Spain' },
  { prefix: '351', flag: '🇵🇹', name: 'Portugal' },
  { prefix: '31',  flag: '🇳🇱', name: 'Netherlands' },
  { prefix: '32',  flag: '🇧🇪', name: 'Belgium' },
  { prefix: '41',  flag: '🇨🇭', name: 'Switzerland' },
  { prefix: '43',  flag: '🇦🇹', name: 'Austria' },
  { prefix: '46',  flag: '🇸🇪', name: 'Sweden' },
  { prefix: '47',  flag: '🇳🇴', name: 'Norway' },
  { prefix: '45',  flag: '🇩🇰', name: 'Denmark' },
  { prefix: '358', flag: '🇫🇮', name: 'Finland' },
  { prefix: '48',  flag: '🇵🇱', name: 'Poland' },
  { prefix: '420', flag: '🇨🇿', name: 'Czech Republic' },
  { prefix: '36',  flag: '🇭🇺', name: 'Hungary' },
  { prefix: '40',  flag: '🇷🇴', name: 'Romania' },
  { prefix: '359', flag: '🇧🇬', name: 'Bulgaria' },
  { prefix: '30',  flag: '🇬🇷', name: 'Greece' },
  { prefix: '90',  flag: '🇹🇷', name: 'Turkey' },
  { prefix: '20',  flag: '🇪🇬', name: 'Egypt' },
  { prefix: '27',  flag: '🇿🇦', name: 'South Africa' },
  { prefix: '234', flag: '🇳🇬', name: 'Nigeria' },
  { prefix: '233', flag: '🇬🇭', name: 'Ghana' },
  { prefix: '254', flag: '🇰🇪', name: 'Kenya' },
  { prefix: '255', flag: '🇹🇿', name: 'Tanzania' },
  { prefix: '256', flag: '🇺🇬', name: 'Uganda' },
  { prefix: '251', flag: '🇪🇹', name: 'Ethiopia' },
  { prefix: '212', flag: '🇲🇦', name: 'Morocco' },
  { prefix: '216', flag: '🇹🇳', name: 'Tunisia' },
  { prefix: '213', flag: '🇩🇿', name: 'Algeria' },
  { prefix: '218', flag: '🇱🇾', name: 'Libya' },
  { prefix: '249', flag: '🇸🇩', name: 'Sudan' },
  { prefix: '966', flag: '🇸🇦', name: 'Saudi Arabia' },
  { prefix: '971', flag: '🇦🇪', name: 'UAE' },
  { prefix: '974', flag: '🇶🇦', name: 'Qatar' },
  { prefix: '965', flag: '🇰🇼', name: 'Kuwait' },
  { prefix: '968', flag: '🇴🇲', name: 'Oman' },
  { prefix: '973', flag: '🇧🇭', name: 'Bahrain' },
  { prefix: '962', flag: '🇯🇴', name: 'Jordan' },
  { prefix: '961', flag: '🇱🇧', name: 'Lebanon' },
  { prefix: '963', flag: '🇸🇾', name: 'Syria' },
  { prefix: '964', flag: '🇮🇶', name: 'Iraq' },
  { prefix: '98',  flag: '🇮🇷', name: 'Iran' },
  { prefix: '972', flag: '🇮🇱', name: 'Israel' },
  { prefix: '55',  flag: '🇧🇷', name: 'Brazil' },
  { prefix: '52',  flag: '🇲🇽', name: 'Mexico' },
  { prefix: '54',  flag: '🇦🇷', name: 'Argentina' },
  { prefix: '56',  flag: '🇨🇱', name: 'Chile' },
  { prefix: '57',  flag: '🇨🇴', name: 'Colombia' },
  { prefix: '51',  flag: '🇵🇪', name: 'Peru' },
  { prefix: '58',  flag: '🇻🇪', name: 'Venezuela' },
];
COUNTRY_MAP.sort((a, b) => b.prefix.length - a.prefix.length);

function detectCountry(phoneDigits) {
  for (const c of COUNTRY_MAP) {
    if (phoneDigits.startsWith(c.prefix)) return c;
  }
  return { flag: '🌐', name: 'Unknown' };
}

function formatPhoneDisplay(phoneDigits) {
  return '+' + phoneDigits;
}

// ═══════════════════════════════════════════
//  PERMISSION
// ═══════════════════════════════════════════
function isOwner(uid) { return readDb(OWNERS_FILE, [OWNER_ID]).includes(uid); }
function isAdmin(uid) { if (isOwner(uid)) return true; return readDb(ADMIN_FILE, []).includes(uid); }

// ═══════════════════════════════════════════
//  MAINTENANCE MODE
// ═══════════════════════════════════════════
function getMaintenance() { return readDb(MAINTENANCE_FILE, { active: false, reason: '' }); }
function setMaintenance(active, reason = '') { writeDb(MAINTENANCE_FILE, { active, reason, setAt: Date.now() }); }
function isMaintenanceActive() { return getMaintenance().active === true; }

const FEATURE_LABELS = { fix: 'Fix Merah / Riset OTP', cekbio: 'Cek Bio' };
function getFeatureMaintenance(feature) {
  const d = readDb(MAINTENANCE_FILE, { active: false, reason: '' });
  const f = d.features && d.features[feature];
  return f && f.active ? f : { active: false, reason: '', setAt: 0 };
}
function isFeatureMaintenance(feature) {
  return isMaintenanceActive() || getFeatureMaintenance(feature).active === true;
}
const VIP_FREEZE_FILE = path.join(DB_DIR, 'vip_freeze.json');
function getVipFreeze() { return readDb(VIP_FREEZE_FILE, { active: false, reason: '', setAt: 0 }); }

function freezeFixExpiry(sinceMs, downtimeMs) {
  const prem = getPrem(); let count = 0;
  for (const uid of Object.keys(prem)) {
    const u = prem[uid];
    if (u && u.fix_expires && u.fix_expires > sinceMs) { u.fix_expires += downtimeMs; count++; }
  }
  if (count) setPrem(prem);
  return count;
}
function setFeatureMaintenance(feature, active, reason = '') {
  const d = readDb(MAINTENANCE_FILE, { active: false, reason: '' });
  d.features = d.features && typeof d.features === 'object' ? d.features : {};
  if (active) {
    d.features[feature] = { active: true, reason, setAt: Date.now() };
    writeDb(MAINTENANCE_FILE, d);
    return null;
  }
  const prev = d.features[feature];
  delete d.features[feature];
  writeDb(MAINTENANCE_FILE, d);
  if (!prev?.active || !prev.setAt) return { frozenUsers: 0, downtimeMin: 0 };
  const downtimeMs = Date.now() - prev.setAt;
  if (downtimeMs <= 0) return { frozenUsers: 0, downtimeMin: 0 };
  return { frozenUsers: 0, downtimeMin: Math.round(downtimeMs / 60000) };
}
function featureMaintenanceReply(feature) {
  const label = FEATURE_LABELS[feature] || feature;
  const reason = esc(getFeatureMaintenance(feature).reason || 'Tidak ada keterangan');
  return `<blockquote>🔧 <b>${esc(label.toUpperCase())} MAINTENANCE</b>\n⚙️ Fitur ini lagi diperbaiki, fitur lain tetap jalan seperti biasa.\n📋 Alasan: ${reason}</blockquote>`;
}

// ═══════════════════════════════════════════
//  BAN SYSTEM
// ═══════════════════════════════════════════
function getBans()  { return readDb(BAN_FILE, {}); }
function saveBans(d) { writeDb(BAN_FILE, d); }
function isBanned(uid) { const b = getBans(); return !!b[String(uid)]; }
function getBanInfo(uid) { return getBans()[String(uid)] || null; }
function isBroadcastBlockedUser(u) {
  const uid = typeof u === 'object' ? (u.id ?? u.userId ?? u.chatId) : u;
  if (uid === undefined || uid === null) return false;
  return isBanned(uid);
}
function banUser(uid, reason, byId) {
  const b = getBans();
  b[String(uid)] = { reason: reason || '-', bannedBy: byId, bannedAt: Date.now() };
  saveBans(b);
}
function unbanUser(uid) {
  const b = getBans(); delete b[String(uid)]; saveBans(b);
}

// ═══════════════════════════════════════════
//  PREMIUM
// ═══════════════════════════════════════════
function getPrem()        { return readDb(PREMIUM_FILE, {}); }
function setPrem(d)       { writeDb(PREMIUM_FILE, d); }
function getUserPrem(uid) { return getPrem()[String(uid)] || {}; }
function setUserPrem(uid, patch) {
  const p = getPrem(); const k = String(uid);
  p[k] = { ...(p[k] || {}), ...patch }; setPrem(p);
}
function delUserPrem(uid, feature = 'all') {
  const p = getPrem(); const k = String(uid);
  if (!p[k]) return false;
  if (feature === 'all') delete p[k];
  else if (feature === 'fix') { delete p[k].fix_expires; delete p[k].fix_credits; delete p[k].fix_permanent; }
  setPrem(p); return true;
}
function hasOwnSmtp(uid) {
  const all = readDb(SMTP_FILE, []);
  return all.some(s => s.ownerId === uid);
}
function hasFixAccess(uid) {
  if (isAdmin(uid)) return true;
  const u = getUserPrem(uid);
  if (u.fix_permanent) return true;
  if (u.fix_expires && u.fix_expires > Date.now()) return true;
  if (u.fix_credits && u.fix_credits > 0) return true;
  // Free users with their own smtp can fix
  if (hasOwnSmtp(uid)) return true;
  return false;
}
function deductFixCredit(uid) {
  if (isAdmin(uid)) return;
  const u = getUserPrem(uid);
  if (u.fix_permanent) return;
  if (u.fix_expires && u.fix_expires > Date.now()) return;
  if (u.fix_credits && u.fix_credits > 0) setUserPrem(uid, { fix_credits: u.fix_credits - 1 });
}
function isPremium(uid) { return hasFixAccess(uid); }

// ═══════════════════════════════════════════
//  REWARD / SALDO SYSTEM
// ═══════════════════════════════════════════
function getSaldo(uid)       { return getUserPrem(uid).saldo || 0; }
function addSaldo(uid, amt)  { const cur = getUserPrem(uid); setUserPrem(uid, { saldo: (cur.saldo || 0) + amt }); }
function getRewardRate()     { return getSettings().reward_rate ?? DEFAULT_REWARD_RATE; }
function getMinWd()          { return getSettings().reward_min_wd ?? DEFAULT_MIN_WD; }
function getWdRequests()     { return readDb(WD_FILE, {}); }
function saveWdRequests(d)   { writeDb(WD_FILE, d); }
function createWdRequest(userId, username, amount, method) {
  const all = getWdRequests();
  const wdId = `WD${userId}${Date.now().toString(36).toUpperCase()}`;
  all[wdId] = { userId, username: username || null, amount, method, status: 'pending', createdAt: Date.now() };
  saveWdRequests(all); return wdId;
}

// ═══════════════════════════════════════════
//  PAYMENT GATEWAY SETTING
// ═══════════════════════════════════════════
function getPaymentGateway() { return getSettings().payment_gateway || 'pakasir'; }
function setPaymentGateway(gw) { setSetting('payment_gateway', gw); }
function gwLabelOf(gw) { return gw === 'sanpay' ? '🟢 SanPay (NeoPay)' : gw === 'hoose' ? '🟣 Hoose QRIS' : gw === 'manual' ? '🟠 Manual QRIS (ACC WhatsApp)' : '🔵 Pakasir'; }
function gwShortOf(gw) { return gw === 'sanpay' ? '🟢 SanPay' : gw === 'hoose' ? '🟣 Hoose' : gw === 'manual' ? '🟠 Manual' : '🔵 Pakasir'; }

// ═══════════════════════════════════════════
//  REFERRAL SYSTEM
// ═══════════════════════════════════════════
function getRefData()  { return readDb(REFERRAL_FILE, {}); }
function saveRefData(d) { writeDb(REFERRAL_FILE, d); }
function getRefLink(uid) { return `https://t.me/${BOT_USERNAME}?start=ref${uid}`; }

function processReferral(newUserId, referrerId) {
  if (newUserId === referrerId) return false;
  const data = getRefData();
  const nk = String(newUserId); const rk = String(referrerId);
  if (data[nk]?.referredBy) return false;
  data[nk] = { referredBy: rk, joinedAt: Date.now() };
  if (!data[rk]) data[rk] = { referredUsers: [], totalEarned: 0 };
  if (!Array.isArray(data[rk].referredUsers)) data[rk].referredUsers = [];
  if (!data[rk].referredUsers.includes(nk)) {
    data[rk].referredUsers.push(nk);
    const cur = getUserPrem(parseInt(rk));
    setUserPrem(parseInt(rk), { fix_credits: (cur.fix_credits || 0) + REFERRAL_FIX_CREDITS });
    data[rk].totalEarned = (data[rk].totalEarned || 0) + REFERRAL_FIX_CREDITS;
  }
  saveRefData(data); return true;
}

function getReferrerId(userId) {
  return getRefData()[String(userId)]?.referredBy || null;
}

function getRefStats(uid) {
  const data = getRefData(); const k = String(uid); const info = data[k] || {};
  return {
    referredBy: info.referredBy || null,
    inviteCount: Array.isArray(info.referredUsers) ? info.referredUsers.length : 0,
    totalEarned: info.totalEarned || 0,
  };
}

// ═══════════════════════════════════════════
//  USERS TRACKING + WELCOME NOTIF
// ═══════════════════════════════════════════
async function notifyNewUserChannel(u) {
  if (!CHANNEL_ID) return;
  try {
    const uname = u.username ? `@${esc(u.username)}` : '<i>no username</i>';
    await sendRichTelegramMessage(CHANNEL_ID,
      `<blockquote>👤 <b>USER BARU BERGABUNG!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `🆔 ID       : <a href="tg://user?id=${u.id}"><b>${u.id}</b></a>\n` +
      `👤 Nama     : ${esc(u.first_name || '')}\n` +
      `🔗 Username : ${uname}\n` +
      `⏰ Waktu    : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
        [btnUrl('💬 𝐎𝐩𝐞𝐧 𝐔𝐬𝐞𝐫 𝐂𝐡𝐚𝐭', `tg://user?id=${u.id}`, 'primary')],
        [btnUrl(`⚙️ 𝐎𝐩𝐞𝐧 𝐁𝐨𝐭 𝐅𝐢𝐱`, `https://t.me/${BOT_USERNAME}`, 'primary')],
      ]}}
    );
  } catch {}
}

function trackUser(ctx) {
  try {
    const u = ctx.from; if (!u) return;
    const list = readDb(USERS_FILE, []);
    if (!list.find(x => x.id === u.id)) {
      list.push({ id: u.id, username: u.username || null, first_name: u.first_name || null, added_at: Date.now() });
      writeDb(USERS_FILE, list);
      notifyNewUserChannel(u);
    }
  } catch {}
}

// ═══════════════════════════════════════════
//  MIDDLEWARE : BAN + MAINTENANCE
// ═══════════════════════════════════════════
bot.use(async (ctx, next) => {
  const uid = ctx.from?.id;
  if (!uid) return next();

  if (isOwner(uid)) { trackUser(ctx); return next(); }

  if (isMaintenanceActive() && !isOwner(uid)) {
    const mtc = getMaintenance();
    try {
      await ctx.reply(
        `<blockquote>🔧 <b>BOT SEDANG MAINTENANCE</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `⚙️ Bot sedang dalam perbaikan.\n📋 Alasan: ${esc(mtc.reason || 'Tidak ada keterangan')}\n\n` +
        `Mohon tunggu & coba lagi nanti.\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch {}
    return;
  }

  if (!isAdmin(uid) && isBanned(uid)) {
    const info = getBanInfo(uid);
    try {
      await ctx.reply(
        `<blockquote>🚫 <b>AKSES DIBLOKIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n❌ Akun kamu telah diblokir dari bot ini.\n📋 Alasan: ${esc(info?.reason || '-')}\n\nHubungi admin jika ada kesalahan.</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch {}
    return;
  }

  trackUser(ctx);
  return next();
});

// ═══════════════════════════════════════════
//  PRICING
// ═══════════════════════════════════════════
function loadPricing() {
  const ovr = readDb(PRICING_FILE, {}); const result = {};
  for (const k of Object.keys(DEFAULT_PRICING)) {
    result[k] = { ...DEFAULT_PRICING[k], ...(ovr[k] || {}) };
    if (result[k].days) result[k].hours = result[k].days * 24;
  }
  return result;
}
function savePriceOverride(key, patch) {
  const ovr = readDb(PRICING_FILE, {}); ovr[key] = { ...(ovr[key] || {}), ...patch }; writeDb(PRICING_FILE, ovr);
}
function resetPricing() { writeDb(PRICING_FILE, {}); }
function hoursLabel(h) { if (h == null) return 'Permanen ♾️'; if (h % 24 === 0) return `${h / 24} Hari`; return `${h} Jam`; }

// ═══════════════════════════════════════════
//  ORDERS (Manual ACC)
// ═══════════════════════════════════════════
function getOrders() { return readDb(ORDERS_FILE, {}); }
function saveOrder(orderId, data) { const o = getOrders(); o[orderId] = data; writeDb(ORDERS_FILE, o); }
function deleteOrder(orderId) { const o = getOrders(); delete o[orderId]; writeDb(ORDERS_FILE, o); }

// ═══════════════════════════════════════════
//  TRANSACTION HISTORY / STORE ANALYTICS
// ═══════════════════════════════════════════
const MAX_TRANSACTION_HISTORY = 5000;

function getHistoryEntries() {
  const raw = readDb(HISTORY_DB, []);
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') return Object.values(raw);
  return [];
}

function saveHistoryEntries(entries) {
  writeDb(HISTORY_DB, Array.isArray(entries) ? entries.slice(0, MAX_TRANSACTION_HISTORY) : []);
}

function upsertTransactionHistory(orderId, patch = {}) {
  const key = String(orderId);
  const list = getHistoryEntries();
  const idx = list.findIndex(x => String(x?.orderId || '') === key);
  const base = idx >= 0 ? list[idx] : {
    orderId: key,
    createdAt: Date.now(),
    status: 'PENDING',
  };

  const next = {
    ...base,
    ...patch,
    orderId: key,
    updatedAt: Date.now(),
  };

  if (idx >= 0) list[idx] = next;
  else list.unshift(next);

  saveHistoryEntries(list);
  return next;
}

function getTransactionHistoryByUser(uid) {
  return getHistoryEntries()
    .filter(x => String(x?.userId) === String(uid))
    .sort((a, b) => Number(b?.updatedAt || b?.paidAt || b?.createdAt || 0) - Number(a?.updatedAt || a?.paidAt || a?.createdAt || 0));
}

function historyStatusIsPaid(status) {
  return ['PAID', 'SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'SETTLED', 'SETTLEMENT'].includes(String(status || '').toUpperCase());
}

function historyDateKey(ts, monthOnly = false) {
  const d = new Date(Number(ts) || 0);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    ...(monthOnly ? { month: '2-digit' } : { month: '2-digit', day: '2-digit' }),
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return monthOnly ? `${map.year}-${map.month}` : `${map.year}-${map.month}-${map.day}`;
}

function transactionStatusLabel(status) {
  const s = String(status || 'PENDING').toUpperCase();
  if (historyStatusIsPaid(s)) return '✅ PAID';
  if (s === 'CANCELLED') return '❌ DIBATALKAN';
  if (s === 'EXPIRED') return '⏰ EXPIRED';
  if (s === 'REJECTED') return '🚫 DITOLAK';
  return '⏳ PENDING';
}

function getPremiumPlanActiveCount() {
  const prem = getPrem();
  let total = 0;
  for (const p of Object.values(prem)) {
    if (p?.free_plus || p?.fix_permanent || (p?.fix_expires && p.fix_expires > Date.now())) total++;
  }
  return total;
}

function getStoreStats(uid) {
  const all = getHistoryEntries();
  const paid = all.filter(x => historyStatusIsPaid(x?.status));
  const today = historyDateKey(Date.now());
  const month = historyDateKey(Date.now(), true);

  let revenue = 0;
  let todayRevenue = 0;
  let monthRevenue = 0;
  const productCounts = new Map();

  for (const x of paid) {
    const amount = Number(x?.amount || 0);
    revenue += amount;
    const at = x?.paidAt || x?.updatedAt || x?.createdAt;
    if (historyDateKey(at) === today) todayRevenue += amount;
    if (historyDateKey(at, true) === month) monthRevenue += amount;

    const label = String(x?.productLabel || x?.productKey || 'Unknown');
    productCounts.set(label, (productCounts.get(label) || 0) + 1);
  }

  const top = [...productCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const mine = paid.filter(x => String(x?.userId) === String(uid));

  return {
    users: readDb(USERS_FILE, []).length,
    activePremium: getPremiumPlanActiveCount(),
    pendingOrders: Object.keys(getOrders()).length,
    totalTransactions: paid.length,
    totalRevenue: revenue,
    todayTransactions: paid.filter(x => historyDateKey(x?.paidAt || x?.updatedAt || x?.createdAt) === today).length,
    todayRevenue,
    monthTransactions: paid.filter(x => historyDateKey(x?.paidAt || x?.updatedAt || x?.createdAt, true) === month).length,
    monthRevenue,
    uniqueBuyers: new Set(paid.map(x => String(x?.userId))).size,
    topProduct: top ? `${top[0]} (${top[1]}x)` : 'Belum ada transaksi',
    myTransactions: mine.length,
    mySpent: mine.reduce((sum, x) => sum + Number(x?.amount || 0), 0),
  };
}

function buildDashboardText(uid) {
  const st = getStoreStats(uid);

  if (isAdmin(uid)) {
    return `<blockquote>📊 <b>DASHBOARD STATISTIK</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
👥 Total User       : <b>${st.users}</b>
💎 Premium Aktif    : <b>${st.activePremium}</b>
🛒 Transaksi Sukses : <b>${st.totalTransactions}</b>
👤 Buyer Unik       : <b>${st.uniqueBuyers}</b>
💰 Total Omzet      : <b>${rupiah(st.totalRevenue)}</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
📅 Hari Ini         : <b>${st.todayTransactions} transaksi</b>
💵 Omzet Hari Ini   : <b>${rupiah(st.todayRevenue)}</b>
📆 Bulan Ini        : <b>${st.monthTransactions} transaksi</b>
💵 Omzet Bulan Ini  : <b>${rupiah(st.monthRevenue)}</b>
⏳ Order Pending    : <b>${st.pendingOrders}</b>
🏆 Produk Terlaris  : <b>${esc(st.topProduct)}</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Data dihitung dari transaksi tersimpan di history.json.</i></blockquote>`;
  }

  return `<blockquote>📊 <b>DASHBOARD AKUN</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
👥 Total User Bot   : <b>${st.users}</b>
🛒 Transaksi Kamu   : <b>${st.myTransactions}</b>
💰 Total Belanja    : <b>${rupiah(st.mySpent)}</b>
🎁 Referral         : <b>${getRefStats(uid).inviteCount} orang</b>
💳 Saldo Reward     : <b>${rupiah(getSaldo(uid))}</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Statistik omzet toko hanya tersedia untuk admin.</i></blockquote>`;
}

function historyEntryText(x) {
  const when = x?.paidAt || x?.updatedAt || x?.createdAt;
  const time = when ? new Date(when).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '-';
  return `📦 <b>${esc(x?.productLabel || x?.productKey || 'Produk')}</b>
💰 ${rupiah(x?.amount || 0)}
🆔 <code>${esc(x?.orderId || '-')}</code>
📌 ${transactionStatusLabel(x?.status)}
⏰ ${esc(time)}`;
}

// ═══════════════════════════════════════════
//  WAJIB JOIN CHANNEL (2 CHANNEL + 1 OPSIONAL)
// ═══════════════════════════════════════════
async function isJoinedSingleChannel(uid, channelId) {
  try {
    const m = await bot.telegram.getChatMember(channelId, uid);
    return ['member','administrator','creator','restricted'].includes(m.status);
  } catch { return false; }
}
// Channel / grup ke-3 (opsional): isi CHANNEL_3_ID dan CHANNEL_3_LINK di config.js. Kosong = tidak dipakai.
// Supaya bot bisa mengecek join, bot harus jadi admin di channel/grup itu.
const CHANNEL_3_ID = APP_CFG.CHANNEL_3_ID;
const CHANNEL_3_LINK = APP_CFG.CHANNEL_3_LINK;
const CHANNEL_3_LABEL = APP_CFG.CHANNEL_3_LABEL || 'Join Channel 3';
const hasChannel3 = !!(CHANNEL_3_ID && CHANNEL_3_LINK);

// Channel yang dipakai = yang ID dan link-nya terisi di config.js. Kosong semua = tidak ada saran join.
function joinChannels() {
  return [
    { id: CHANNEL_ID, link: CHANNEL_LINK, label: '📢 Join Channel' },
    { id: CHANNEL_2_ID, link: CHANNEL_2_LINK, label: '📢 Join Grup Notif' },
    ...(hasChannel3 ? [{ id: CHANNEL_3_ID, link: CHANNEL_3_LINK, label: `📢 ${CHANNEL_3_LABEL}` }] : []),
  ].filter(c => c.id && c.link);
}
async function isJoinedAllChannels(uid) {
  const list = joinChannels();
  if (!list.length) return true;
  return (await Promise.all(list.map(c => isJoinedSingleChannel(uid, c.id)))).every(Boolean);
}
async function requireJoined(ctx) {
  if (isOwner(ctx.from.id)) return true;
  if (await isJoinedAllChannels(ctx.from.id)) return true;
  const list = joinChannels();
  await ctx.reply(
    `<blockquote>🚫 <b>KALO MAU JOIN AJA</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
ga wajib join, bebas semau kamu
${list.map(c => `📢 ${esc(c.link)}`).join('\n')}</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
      ...list.map(c => [btnUrl(c.label, c.link, 'success')]),
      [btn('✅ Sudah Join Semua : Cek Ulang', 'check_join', 'primary')],
    ]}}
  );
  return true;
}
bot.action('check_join', async (ctx) => {
  try { await ctx.answerCbQuery(); } catch {}
  if (await isJoinedAllChannels(ctx.from.id)) {
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply('✅ Verifikasi berhasil! Ketik /start untuk mulai.');
  } else {
    const n = joinChannels().length;
    await ctx.reply(`❌ Belum terdeteksi. Pastikan sudah join ${n <= 1 ? 'channelnya' : n === 2 ? 'kedua channel' : 'ketiga channel'} lalu coba lagi.`);
  }
});

// ═══════════════════════════════════════════
//  TRX CANVAS : PREMIUM RECEIPT (Clean Design)
// ═══════════════════════════════════════════
function buildReceiptSVG({ orderId, productLabel, amount, duration, status = 'PAID', time, username }) {
    const W = 400;
    const escSvg = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    const trunc = (s, n) => String(s ?? '').length > n ? String(s).slice(0, n-1) + '…' : String(s ?? '');

    const BRI_BLUE   = '#005EB8';
    const BRI_BLUE2  = '#003F7F';
    const BRI_ORANGE = '#F47920';
    const TEXT_DARK  = '#1A1A1A';
    const TEXT_GRAY  = '#666666';
    const BORDER     = '#DDDDDD';
    const BG_STRIPE  = '#F5F8FF';

    const rows = [
      ['No. Transaksi', trunc(orderId, 24)],
      ['Produk',        trunc(productLabel, 24)],
      ['Durasi',        duration],
      ['Tanggal',       trunc(time, 24)],
      ['Status',        status],
    ];

    const HEADER_H   = 100;
    const DIVTOP_Y   = HEADER_H;
    const ZIGZAG_H   = 14;
    const BODY_Y     = DIVTOP_Y + ZIGZAG_H;
    const CHECK_CY   = BODY_Y + 54;
    const STATUS_Y   = CHECK_CY + 44;
    const AMOUNT_Y   = STATUS_Y + 42;
    const SEP1_Y     = AMOUNT_Y + 18;
    const USER_Y     = SEP1_Y + 20;
    const SEP2_Y     = USER_Y + 18;
    const ROW_H      = 46;
    const ROWS_Y     = SEP2_Y + 10;
    const ROWS_BOT   = ROWS_Y + rows.length * ROW_H;
    const SEP3_Y     = ROWS_BOT + 8;
    const BAR_Y      = SEP3_Y + 14;
    const FOOTER_Y   = BAR_Y + 46;
    const H          = FOOTER_Y + 60;

    const zigzagCount = 18;
    const zStep = W / zigzagCount;
    let zigzag = 'M0,' + DIVTOP_Y;
    for (let i = 0; i < zigzagCount; i++) {
      zigzag += ' L' + ((i + 0.5) * zStep).toFixed(1) + ',' + (DIVTOP_Y - ZIGZAG_H);
      zigzag += ' L' + ((i + 1) * zStep).toFixed(1) + ',' + DIVTOP_Y;
    }
    zigzag += ' L' + W + ',' + H + ' L0,' + H + ' Z';

    const zBot = FOOTER_Y;
    let zigzagBot = 'M0,' + zBot;
    for (let i = 0; i < zigzagCount; i++) {
      zigzagBot += ' L' + ((i + 0.5) * zStep).toFixed(1) + ',' + (zBot + ZIGZAG_H);
      zigzagBot += ' L' + ((i + 1) * zStep).toFixed(1) + ',' + zBot;
    }
    zigzagBot += ' L' + W + ',' + H + ' L0,' + H + ' Z';

    const bHeights = [22,14,30,10,24,16,32,12,20,26,28,15,22,19,30,13,21,17,27,20];
    const barcode = Array.from({length: 34}, (_, i) => {
      const bx = (22 + i * 10.5).toFixed(1);
      const bh = bHeights[i % bHeights.length];
      const by = BAR_Y + (36 - bh);
      const fill = i % 3 === 0 ? BRI_BLUE : '#222222';
      const op = (0.6 + (i % 4) * 0.1).toFixed(1);
      return '<rect x="' + bx + '" y="' + by + '" width="' + (1 + i % 2) + '" height="' + bh + '" fill="' + fill + '" opacity="' + op + '"/>';
    }).join('');

    let rowsHtml = '';
    rows.forEach(([label, val], idx) => {
      const ry = ROWS_Y + idx * ROW_H;
      const bg = idx % 2 === 0 ? BG_STRIPE : '#FFFFFF';
      const isStatus = label === 'Status';
      const valColor = isStatus ? '#00873C' : TEXT_DARK;
      const valWeight = isStatus ? '700' : '600';
      const valText = isStatus ? (val + '  ✓') : val;
      rowsHtml += '<rect x="0" y="' + ry + '" width="' + W + '" height="' + ROW_H + '" fill="' + bg + '"/>';
      rowsHtml += '<rect x="0" y="' + ry + '" width="4" height="' + ROW_H + '" fill="' + (idx % 2 === 0 ? BRI_BLUE : BRI_ORANGE) + '" opacity="0.5"/>';
      rowsHtml += '<text x="18" y="' + (ry + 18) + '" font-family="Arial,sans-serif" font-size="9" fill="' + TEXT_GRAY + '" letter-spacing="0.5" font-weight="600">' + escSvg(label) + '</text>';
      rowsHtml += '<text x="' + (W - 16) + '" y="' + (ry + 33) + '" font-family="Arial,sans-serif" font-size="11.5" fill="' + valColor + '" text-anchor="end" font-weight="' + valWeight + '">' + escSvg(valText) + '</text>';
      rowsHtml += '<line x1="0" y1="' + (ry + ROW_H - 0.5) + '" x2="' + W + '" y2="' + (ry + ROW_H - 0.5) + '" stroke="' + BORDER + '" stroke-width="0.8"/>';
    });

    return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<svg width="' + W + '" height="' + H + '" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '">' +
    '<defs>' +
      '<linearGradient id="hdrGrad" x1="0" y1="0" x2="1" y2="0">' +
        '<stop offset="0%" stop-color="' + BRI_BLUE2 + '"/>' +
        '<stop offset="100%" stop-color="' + BRI_BLUE + '"/>' +
      '</linearGradient>' +
      '<filter id="shad" x="-5%" y="-5%" width="110%" height="115%">' +
        '<feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#00000022"/>' +
      '</filter>' +
    '</defs>' +
    '<rect width="' + W + '" height="' + H + '" rx="4" fill="#e0e0e0" filter="url(#shad)"/>' +
    '<rect x="0" y="0" width="' + W + '" height="' + HEADER_H + '" fill="url(#hdrGrad)"/>' +
    Array.from({length: 8}, (_, i) => '<line x1="' + (i * 52) + '" y1="0" x2="' + (i * 52) + '" y2="' + HEADER_H + '" stroke="white" stroke-width="0.5" opacity="0.08"/>').join('') +
    '<rect x="16" y="20" width="52" height="28" rx="4" fill="white"/>' +
    '<text x="42" y="39" font-family="\'Arial Black\',Arial,sans-serif" font-size="14" font-weight="900" fill="' + BRI_BLUE + '" text-anchor="middle" letter-spacing="-0.5">' + BRAND_LOGO + '</text>' +
    '<rect x="16" y="48" width="52" height="3" rx="1.5" fill="' + BRI_ORANGE + '"/>' +
    '<text x="82" y="36" font-family="\'Arial Black\',Arial,sans-serif" font-size="12" font-weight="900" fill="white" letter-spacing="1">Dilez Bukti Payment</text>' +
    '<text x="82" y="54" font-family="Arial,sans-serif" font-size="9" fill="#C8DCFF" letter-spacing="0.5">Bukti Pembayaran Premium</text>' +
    '<line x1="16" y1="78" x2="' + (W - 16) + '" y2="78" stroke="white" stroke-width="0.7" stroke-dasharray="4,5" opacity="0.3"/>' +
    '<text x="' + (W / 2) + '" y="93" text-anchor="middle" font-family="Arial,sans-serif" font-size="8" fill="#A8C8FF" letter-spacing="2">STRUK RESMI · SIMPAN SEBAGAI BUKTI</text>' +
    '<path d="' + zigzag + '" fill="white"/>' +
    '<circle cx="' + (W / 2) + '" cy="' + CHECK_CY + '" r="30" fill="#E8F5EC"/>' +
    '<circle cx="' + (W / 2) + '" cy="' + CHECK_CY + '" r="22" fill="#00873C"/>' +
    '<polyline points="' + (W/2-10) + ',' + CHECK_CY + ' ' + (W/2-2) + ',' + (CHECK_CY+9) + ' ' + (W/2+12) + ',' + (CHECK_CY-10) + '" fill="none" stroke="white" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<text x="' + (W / 2) + '" y="' + STATUS_Y + '" text-anchor="middle" font-family="\'Arial Black\',Arial,sans-serif" font-size="13" font-weight="900" fill="#00873C" letter-spacing="0.5">Transaksi Berhasil</text>' +
    '<text x="' + (W / 2) + '" y="' + AMOUNT_Y + '" text-anchor="middle" font-family="\'Arial Black\',Arial,sans-serif" font-size="30" font-weight="900" fill="' + TEXT_DARK + '">' + escSvg(rupiah(amount)) + '</text>' +
    '<line x1="16" y1="' + SEP1_Y + '" x2="' + (W - 16) + '" y2="' + SEP1_Y + '" stroke="' + BORDER + '" stroke-width="1"/>' +
    '<text x="16" y="' + USER_Y + '" font-family="Arial,sans-serif" font-size="9" fill="' + TEXT_GRAY + '">' + escSvg(username ? '@' + username : 'Ref: ' + trunc(orderId, 20)) + '</text>' +
    '<text x="' + (W - 16) + '" y="' + USER_Y + '" text-anchor="end" font-family="Arial,sans-serif" font-size="9" fill="' + BRI_BLUE + '" font-weight="600">' + BRAND_FOOT + '</text>' +
    '<line x1="0" y1="' + SEP2_Y + '" x2="' + W + '" y2="' + SEP2_Y + '" stroke="' + BORDER + '" stroke-width="1"/>' +
    rowsHtml +
    '<line x1="16" y1="' + SEP3_Y + '" x2="' + (W - 16) + '" y2="' + SEP3_Y + '" stroke="' + BORDER + '" stroke-width="1" stroke-dasharray="6,4"/>' +
    barcode +
    '<text x="' + (W / 2) + '" y="' + (BAR_Y + 50) + '" text-anchor="middle" font-family="\'Courier New\',monospace" font-size="7.5" fill="' + TEXT_GRAY + '" letter-spacing="2">' + escSvg(orderId.slice(0, 18).toUpperCase()) + '</text>' +
    '<path d="' + zigzagBot + '" fill="#F0F4FF"/>' +
    '<text x="' + (W / 2) + '" y="' + (FOOTER_Y + 20) + '" text-anchor="middle" font-family="\'Arial Black\',Arial,sans-serif" font-size="10" fill="' + BRI_BLUE + '" letter-spacing="1.5">@' + escSvg(BOT_USERNAME) + '</text>' +
    '<text x="' + (W / 2) + '" y="' + (FOOTER_Y + 38) + '" text-anchor="middle" font-family="Arial,sans-serif" font-size="7.5" fill="' + TEXT_GRAY + '" letter-spacing="1">Powered by Dilez  ·  v' + escSvg(BOT_VERSION) + '</text>' +
    '</svg>';
}

async function generateReceiptPng(data) {
  try { return await sharp(Buffer.from(buildReceiptSVG(data))).png().toBuffer(); }
  catch { return null; }
}

// ═══════════════════════════════════════════
//  QRIS CANVAS : STYLED PAYMENT IMAGE
// ═══════════════════════════════════════════
let _qrisBgCache = null;
async function fetchQrisBg() {
  if (_qrisBgCache) return _qrisBgCache;
  try {
    const res = await axios.get('https://files.catbox.moe/7qpfbx.jpg', { responseType: 'arraybuffer', timeout: 7000 });
    _qrisBgCache = Buffer.from(res.data);
    return _qrisBgCache;
  } catch { return null; }
}

async function buildQrisCanvas(qrBuffer, productLabel, amount, orderId) {
  const W = 430, H = 630;
  const QR_SIZE = 260;
  const QR_X = Math.floor((W - QR_SIZE) / 2);
  const QR_Y = 175;
  const escSvg = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  const qrResized = await sharp(qrBuffer).resize(QR_SIZE, QR_SIZE).png().toBuffer();
  const bgData = await fetchQrisBg();

  let baseCanvas;
  if (bgData) {
    baseCanvas = await sharp(bgData).resize(W, H, { fit: 'cover', position: 'center' }).png().toBuffer();
  } else {
    const bgSvg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0.5" y2="1">
          <stop offset="0%" stop-color="#080c18"/>
          <stop offset="50%" stop-color="#111828"/>
          <stop offset="100%" stop-color="#0a0f1e"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#bg)"/>
      ${Array.from({length:8},(_,i)=>`<line x1="${i*70}" y1="0" x2="${i*70-60}" y2="${H}" stroke="#ffffff" stroke-width="0.4" opacity="0.04"/>`).join('')}
    </svg>`;
    baseCanvas = await sharp(Buffer.from(bgSvg)).png().toBuffer();
  }

  const overlaySvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="redG" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#c0392b"/>
      <stop offset="100%" stop-color="#ff5252"/>
    </linearGradient>
    <linearGradient id="topFade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="botFade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.78"/>
    </linearGradient>
    <filter id="ts"><feDropShadow dx="0" dy="2" stdDeviation="5" flood-color="#000" flood-opacity="0.9"/></filter>
    <filter id="glow"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <filter id="cardShadow"><feDropShadow dx="0" dy="8" stdDeviation="16" flood-color="#000" flood-opacity="0.55"/></filter>
  </defs>

  <!-- Top fade overlay -->
  <rect width="${W}" height="170" fill="url(#topFade)"/>
  <!-- Bottom fade overlay -->
  <rect y="${H-130}" width="${W}" height="130" fill="url(#botFade)"/>

  <!-- Top red accent line -->
  <rect width="${W}" height="5" fill="url(#redG)"/>

  <!-- TRX BY TWOO NINE -->
  <text x="${W/2}" y="36" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="11" fill="#ff4444" letter-spacing="5" font-weight="900" filter="url(#glow)">✦ TRX BY TWOO NINE ✦</text>

  <!-- PEMBAYARAN QRIS -->
  <text x="${W/2}" y="70" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="20" fill="white" font-weight="900" filter="url(#ts)">💳 PEMBAYARAN QRIS</text>

  <!-- Divider -->
  <line x1="50" y1="83" x2="${W-50}" y2="83" stroke="white" stroke-width="0.8" opacity="0.2"/>

  <!-- Product label -->
  <text x="${W/2}" y="106" text-anchor="middle" font-family="Arial,sans-serif" font-size="12.5" fill="#ddeeff" filter="url(#ts)">${escSvg(productLabel)}</text>

  <!-- Amount -->
  <text x="${W/2}" y="145" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="28" fill="url(#redG)" font-weight="900" filter="url(#ts)">${escSvg(rupiah(amount))}</text>

  <!-- QR white card -->
  <rect x="${QR_X - 22}" y="${QR_Y - 22}" width="${QR_SIZE + 44}" height="${QR_SIZE + 44}" rx="20" fill="white" opacity="0.96" filter="url(#cardShadow)"/>

  <!-- QR corner brackets TL -->
  <rect x="${QR_X-22}" y="${QR_Y-22}" width="34" height="7" rx="3.5" fill="url(#redG)"/>
  <rect x="${QR_X-22}" y="${QR_Y-22}" width="7" height="34" rx="3.5" fill="url(#redG)"/>
  <!-- TR -->
  <rect x="${QR_X+QR_SIZE-12}" y="${QR_Y-22}" width="34" height="7" rx="3.5" fill="url(#redG)"/>
  <rect x="${QR_X+QR_SIZE+15}" y="${QR_Y-22}" width="7" height="34" rx="3.5" fill="url(#redG)"/>
  <!-- BL -->
  <rect x="${QR_X-22}" y="${QR_Y+QR_SIZE+15}" width="34" height="7" rx="3.5" fill="url(#redG)"/>
  <rect x="${QR_X-22}" y="${QR_Y+QR_SIZE-12}" width="7" height="34" rx="3.5" fill="url(#redG)"/>
  <!-- BR -->
  <rect x="${QR_X+QR_SIZE-12}" y="${QR_Y+QR_SIZE+15}" width="34" height="7" rx="3.5" fill="url(#redG)"/>
  <rect x="${QR_X+QR_SIZE+15}" y="${QR_Y+QR_SIZE-12}" width="7" height="34" rx="3.5" fill="url(#redG)"/>

  <!-- Scan hint -->
  <text x="${W/2}" y="${QR_Y+QR_SIZE+46}" text-anchor="middle" font-family="Arial,sans-serif" font-size="10.5" fill="white" letter-spacing="2.5" filter="url(#ts)" opacity="0.88">▲  SCAN QR DI ATAS  ▲</text>

  <!-- Bottom accent -->
  <rect y="${H-5}" width="${W}" height="5" fill="url(#redG)"/>

  <!-- BAYAR DENGAN label -->
  <text x="${W/2}" y="${H-90}" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="#aaccdd" letter-spacing="4" filter="url(#ts)">BAYAR DENGAN</text>

  <!-- Payment methods -->
  <text x="${W/2}" y="${H-58}" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="17" fill="white" font-weight="900" letter-spacing="2" filter="url(#ts)">DANA · OVO · GOPAY · BANK</text>

  <!-- Sub info -->
  <text x="${W/2}" y="${H-30}" text-anchor="middle" font-family="Arial,sans-serif" font-size="9.5" fill="#99bbcc" filter="url(#ts)">Semua m-Banking &amp; e-Wallet didukung</text>

  <!-- Order ID -->
  <text x="${W/2}" y="${H-12}" text-anchor="middle" font-family="Courier New,monospace" font-size="7.5" fill="#557788" letter-spacing="1.2">${escSvg(orderId.slice(0,28).toUpperCase())}</text>
</svg>`;

  try {
    const overlay = await sharp(Buffer.from(overlaySvg)).png().toBuffer();
    return await sharp(baseCanvas)
      .composite([
        { input: overlay, top: 0, left: 0 },
        { input: qrResized, top: QR_Y, left: QR_X },
      ])
      .png()
      .toBuffer();
  } catch {
    return qrBuffer;
  }
}

// ═══════════════════════════════════════════
//  NOTIFIKASI CHANNEL
// ═══════════════════════════════════════════
function botButton() { return [btnUrl(`⚙️ 𝐎𝐩𝐞𝐧 𝐁𝐨𝐭 𝐅𝐢𝐱`, `https://t.me/${BOT_USERNAME}`, 'primary')]; }

async function notifyChannel(text) {
  if (!CHANNEL_ID) return;
  try {
    await sendRichTelegramMessage(CHANNEL_ID, text, {
      parse_mode: 'HTML', disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [botButton()] },
    });
  } catch {}
}

async function notifyChannelPhoto(imgBuf, caption, extraButtons = []) {
  if (!CHANNEL_ID) return null;
  try {
    const allRows = [...(extraButtons.length ? extraButtons : []), botButton()];
    const msg = await sendRichTelegramPhoto(CHANNEL_ID, { source: imgBuf }, {
      caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: allRows }, __native: true,
    });
    if (msg?.message_id) {
      try { await bot.telegram.pinChatMessage(CHANNEL_ID, msg.message_id, { disable_notification: true }); } catch {}
    }
    return msg;
  } catch {}
}

async function notifyTrxSuccess(userId, username, productLabel, amount, orderId, duration) {
  const png = await generateReceiptPng({ orderId, productLabel, amount, duration, status: 'PAID', time: nowId(), username });
  const caption =
    `<blockquote expandable>💸 <b>TRANSAKSI BERHASIL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `👤 User   : <a href="tg://user?id=${userId}">${userId}</a>${username ? ` @${esc(username)}` : ''}\n` +
    `📦 Produk : ${esc(productLabel)}\n💰 Nominal: ${rupiah(amount)}\n⏱ Durasi : ${esc(duration)}\n` +
    `🆔 Order  : <code>${esc(orderId)}</code>\n⏰ Waktu  : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`;
  const userBtn = [btnUrl(username ? `👤 @${username}` : `👤 User ${userId}`, `tg://user?id=${userId}`, 'primary')];
  if (png) await notifyChannelPhoto(png, caption, [userBtn]); else await notifyChannel(caption);

  const users = readDb(USERS_FILE, []);
  const broadcastCaption =
    `<blockquote>🎉 <b>TRANSAKSI SUKSES!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📦 Produk : ${esc(productLabel)}\n💰 Nominal: ${rupiah(amount)}\n⏱ Durasi : ${esc(duration)}\n` +
    `⏰ Waktu  : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `✨ Mau punya akses juga? Ketik /start dan pilih BUY PREM!</blockquote>`;
  const broadcastKb = { reply_markup: { inline_keyboard: [
    [btnUrl(username ? `👤 @${username}` : `👤 Pembeli`, `tg://user?id=${userId}`, 'primary')],
  ]}};
  ;(async () => {
    for (const u of users) {
      if (isBroadcastBlockedUser(u)) continue;
      try {
        if (png) await sendRichTelegramPhoto(u.id, { source: png }, { caption: broadcastCaption, parse_mode: 'HTML', ...broadcastKb });
        else await sendRichTelegramMessage(u.id, broadcastCaption, { parse_mode: 'HTML', ...broadcastKb });
      } catch {}
      await new Promise(r => setTimeout(r, 50));
    }
  })();
}

async function notifyQrisCreated(userId, username, productLabel, amount, orderId, gateway) {
  const gwLabel = gateway === 'sanpay' ? 'SanPay' : gateway === 'hoose' ? 'Hoose' : gateway === 'manual' ? 'Manual QRIS' : 'Pakasir';
  const userTag = username ? ' (@'+esc(username)+')' : '';
  await notifyChannel(
    '<blockquote>💳 <b>TRANSAKSI BARU MASUK!</b>\n' +
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '👤 User   : <a href="tg://user?id='+userId+'">'+userId+'</a>'+userTag+'\n' +
    '📦 Produk : '+esc(productLabel)+'\n' +
    '💰 Total  : <b>'+rupiah(amount)+'</b>\n' +
    '🆔 Order  : <code>'+esc(orderId)+'</code>\n' +
    '💳 Gateway: <b>'+gwLabel+'</b>\n' +
    '⏰ Waktu  : '+nowId()+'\n' +
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '⏳ Menunggu konfirmasi pembayaran...</blockquote>'
  );
}

async function notifyOwnerNewOrder(orderId, userId, username, productLabel, amount, duration) {
  const owners = readDb(OWNERS_FILE, [OWNER_ID]);
  for (const ownerId of owners) {
    try {
      await sendRichTelegramMessage(ownerId,
        `<blockquote>🔔 <b>ORDER BARU</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `👤 User   : <a href="tg://user?id=${userId}">${userId}</a>${username ? ' @'+esc(username) : ''}\n` +
        `📦 Produk : ${esc(productLabel)}\n⏱ Durasi : ${esc(duration)}\n💰 Total  : ${rupiah(amount)}\n` +
        `🆔 Order  : <code>${esc(orderId)}</code>\n⏰ Waktu  : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
          [btn('✅ ACC ORDER', `acc_order_${orderId}`, 'success'), btn('❌ TOLAK', `rej_order_${orderId}`, 'danger')],
        ]}});
    } catch {}
  }
}

function sensorEmail(email) {
  if (!email) return '***';
  const at = email.indexOf('@');
  if (at === -1) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at);
  const visible = local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(3, local.length - 2))}${domain}`;
}

// ═══════════════════════════════════════════
//  FIX CHANNEL NOTIF
// ═══════════════════════════════════════════
function notifFix(userId, username, nomor, smtp) {
  const digits = nomor.replace(/^\+/, '');
  const country = detectCountry(digits);
  const displayPhone = sensorPhone(nomor); // sensor nomor: xxx XXXXX xxx
  const dateStr = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
  const timeStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });

  return (
    `<blockquote>🚀 <b>𝐒𝐔𝐂𝐂𝐄𝐒𝐒 𝐁𝐀𝐍𝐃𝐈𝐍𝐆!</b>\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📋 <b>𝗗𝗘𝗧𝗔𝗜𝗟 𝗟𝗔𝗣𝗢𝗥𝗔𝗡:</b>\n` +
    `🎯 Target: <code>${esc(displayPhone)}</code>\n` +
    `🌍 Negara: ${country.flag} ${esc(country.name)}\n` +
    `✅ Status: <b>BERHASIL</b>\n` +
    `⚙️ Server: Online\n` +
    `👤 User  : <a href="tg://user?id=${userId}">${userId}</a>${username ? ` @${esc(username)}` : ''}\n` +
    `📅 Tanggal: ${esc(dateStr)} | Jam ${esc(timeStr)} WIB\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`
  );
}

function notifFixFail(userId, username, nomor, err) {
  const digits = nomor.replace(/^\+/, '');
  const country = detectCountry(digits);
  return (
    `<blockquote>🔴❌ <b>FIX MERAH GAGAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `👤 User  : <a href="tg://user?id=${userId}">${userId}</a>${username ? ` @${esc(username)}` : ''}\n` +
    `📱 Nomor : <code>${esc(nomor)}</code>\n` +
    `🌍 Negara: ${country.flag} ${esc(country.name)}\n` +
    `❌ Error : ${esc(err)}\n` +
    `⏰ Waktu : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`
  );
}

function notifCekbio(userId, username, s) {
  const uname = username ? ` @${esc(username)}` : '';
  return (
    `<blockquote>🔍 <b>CEK BIO SELESAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `👤 User      : <a href="tg://user?id=${userId}">${userId}</a>${uname}\n` +
    `📁 Total     : ${s.total} nomor\n` +
    `✅ Terdaftar : ${s.reg}\n❌ Tidak     : ${s.notReg}${s.failed ? `\n⚠️ Gagal     : ${s.failed}` : ''}${s.fallback ? `\n🟡 Fallback  : ${s.fallback}` : ''}\n` +
    `⏱ Durasi    : ${s.durTxt}\n⏰ Waktu     : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`
  );
}

// ═══════════════════════════════════════════
//  HELPER
// ═══════════════════════════════════════════
function fmtExpiry(ts, permanent = false) {
  if (permanent) return '♾️ PERMANEN';
  if (!ts) return '-';
  if (ts < Date.now()) return 'kadaluarsa';
  return `${new Date(ts).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} (${Math.round((ts-Date.now())/3600000)}j lagi)`;
}
async function safeAnswer(ctx) { try { await ctx.answerCbQuery(); } catch {} }
async function editMenu(ctx, text, keyboard) {
  try { await ctx.editMessageText(text, { parse_mode: 'HTML', ...keyboard }); }
  catch { try { await ctx.deleteMessage(); } catch {} await ctx.reply(text, { parse_mode: 'HTML', ...keyboard }); }
}

async function editRichFeature(ctx, text, keyboard, loadingText = 'Memuat Data') {
  let manualLoading = null;
  const chatId = ctx.chat?.id;
  try {
    if (chatId) {
      const hint = inferRichLoadingText(loadingText || htmlToPlain(text));
      const draft = await sendRichMessageDraftSafe(chatId, hint);
      await richDelay(getRichDraftDelay());
      if (!draft) manualLoading = await manualLoadingMessage(chatId, hint);
    }
    await editMenu(ctx, text, keyboard);
  } finally {
    if (manualLoading?.message_id && chatId) {
      try { await rawTelegramDeleteMessage(chatId, manualLoading.message_id); } catch {}
    }
  }
}

// ═══════════════════════════════════════════
//  DAILY USAGE TRACKER (BAWA SENDER LIMIT)
// ═══════════════════════════════════════════
function getTodayKey() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}
function getDailyUsage() { return readDb(DAILY_USAGE_FILE, {}); }
function saveDailyUsage(d) { writeDb(DAILY_USAGE_FILE, d); }
function getSenderDailyCount(uid) {
  const all = getDailyUsage();
  const k = `${uid}_${getTodayKey()}`;
  return all[k] || 0;
}
function incSenderDailyCount(uid) {
  const all = getDailyUsage();
  const k = `${uid}_${getTodayKey()}`;
  all[k] = (all[k] || 0) + 1;
  // cleanup old keys
  const today = getTodayKey();
  for (const key of Object.keys(all)) {
    if (!key.endsWith(today)) delete all[key];
  }
  saveDailyUsage(all);
}
function hasFreePlus(uid) {
  const u = getUserPrem(uid);
  return !!(u.free_plus || u.fix_permanent);
}

// ═══════════════════════════════════════════
//  PROMO SYSTEM
// ═══════════════════════════════════════════
function getPromo() { return readDb(PROMO_FILE, { active: false }); }
function savePromo(d) { writeDb(PROMO_FILE, d); }
function getEffectivePrice(baseAmount) {
  const promo = getPromo();
  if (!promo.active || !promo.discount) return baseAmount;
  return Math.floor(baseAmount * (1 - promo.discount / 100));
}

// ═══════════════════════════════════════════
//  SENSOR PHONE NUMBER
// ═══════════════════════════════════════════
function sensorPhone(nomor) {
  const raw = String(nomor).replace(/^\+/, '').replace(/\s/g, '');
  if (raw.length <= 6) return nomor;
  const front = raw.slice(0, 3);
  const back = raw.slice(-3);
  const mid = 'X'.repeat(Math.max(2, raw.length - 6));
  return '+' + front + mid + back;
}

// ═══════════════════════════════════════════
//  KEYBOARD START : REGULAR KEYBOARD BUTTONS
// ═══════════════════════════════════════════
function startKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        [{ text: '🔥 𝗔𝗞𝗦𝗘𝗦 𝗩𝗜𝗣', style: 'success' }],
        [{ text: '💰 𝗕𝗨𝗬 𝗣𝗥𝗘𝗠', style: 'success' }, { text: '📞 𝗖𝗢𝗡𝗧𝗔𝗖', style: 'primary' }],
          [{ text: '📧 𝗕𝗔𝗪𝗔 𝗦𝗘𝗡𝗗𝗘𝗥', style: 'primary' }],
        [{ text: '📊 𝗖𝗘𝗞 𝗕𝗜𝗢', style: 'primary' }],
      ],
      resize_keyboard: true,
    }
  };
}

function mainMenuKeyboard(uid) {
  const cekbioBtn = btn(`📊 CEK BIO${waOnlineCount() > 0 ? ' ✅' : ''}`, 'menu_cekbio', 'primary');
  if (isOwner(uid)) {
    return Markup.inlineKeyboard([
      [btn('⚡ FIX MERAH', 'menu_fitur', 'success'), btn('💰 BUY PREM', 'menu_buyprem', 'success')],
      [btn('🧪 RISET OTP', 'menu_risetotp', 'success'), btn('📥 DOWNLOADER', 'menu_dl', 'primary')],
      [cekbioBtn, btn('📱 SENDER WA', 'menu_addwa', 'primary')],
      [btn('🛠 TOOLS', 'menu_tools', 'primary'), btn('🎁 REWARD', 'menu_reward_admin', 'primary')],
      [btn('📊 DASHBOARD', 'menu_dashboard', 'primary')],
      [btn('✏️ EDIT MT FIX', 'editmt_open', 'primary'), btn('✏️ EDIT MT OTP', 'editmtotp_open', 'primary')],
      [btn('🔐 ADMIN PANEL', 'menu_admin_akses', 'primary')],
      [btn('💳 GATEWAY', 'menu_gateway', 'primary')],
    ]);
  }
  if (isAdmin(uid)) {
    return Markup.inlineKeyboard([
      [btn('⚡ FIX MERAH', 'menu_fitur', 'success'), btn('💰 BUY PREM', 'menu_buyprem', 'success')],
      [btn('🧪 RISET OTP', 'menu_risetotp', 'success'), btn('📥 DOWNLOADER', 'menu_dl', 'primary')],
      [cekbioBtn, btn('💸 REWARD', 'menu_reward_user', 'primary')],
      [btn('📊 DASHBOARD', 'menu_dashboard', 'primary')],
      [btn('✏️ EDIT MT FIX', 'editmt_open', 'primary'), btn('✏️ EDIT MT OTP', 'editmtotp_open', 'primary')],
      [btn('🔐 ADMIN PANEL', 'menu_admin_akses', 'primary')],
    ]);
  }
  return Markup.inlineKeyboard([
    [btn('⚡ FIX MERAH', 'menu_fitur', 'success'), btn('💰 BUY PREM', 'menu_buyprem', 'success')],
    [btn('🧪 RISET OTP', 'menu_risetotp', 'success'), btn('📥 DOWNLOADER', 'menu_dl', 'primary')],
    [cekbioBtn, btn('💸 REWARD', 'menu_reward_user', 'primary')],
    [btn('📊 DASHBOARD', 'menu_dashboard', 'primary')],
  ]);
}

// Statistik publik untuk menu VIP (di-cache 30 detik supaya /start tidak menghitung riwayat transaksi tiap kali)
let publicStatsCache = { at: 0, v: null };
function getPublicStats() {
  if (publicStatsCache.v && Date.now() - publicStatsCache.at < 30000) return publicStatsCache.v;
  const st = getStoreStats(0);
  publicStatsCache = { at: Date.now(), v: { users: st.users, premium: st.activePremium, trx: st.totalTransactions } };
  return publicStatsCache.v;
}

function buildStartText(ctx) {
  const u = ctx.from;
  const uname = u.username ? `@${u.username}` : (u.first_name || 'user');
  const prem = getUserPrem(u.id);
  const fixPermanent = prem.fix_permanent || false;
  const fixExpiry = (!fixPermanent && prem.fix_expires && prem.fix_expires > Date.now()) ? fmtExpiry(prem.fix_expires) : null;
  const fixCredits = prem.fix_credits || 0;
  const saldo = getSaldo(u.id);
  const stats = getRefStats(u.id);
  const ownSmtp = hasOwnSmtp(u.id);
  const waOn = waOnlineCount();
  const waStatus = waOn > 0 ? `🟢 Online (${waOn})` : '🔴 Offline';
  const pubStats = getPublicStats();

  const roleLabel = isOwner(u.id) ? '👑 Owner' : isAdmin(u.id) ? '🛡 Admin' : isPremium(u.id) ? '⭐ Premium' : '👤 Free';
  const accessLabel = fixPermanent ? '♾️ Permanen' : fixExpiry ? fixExpiry : fixCredits > 0 ? `${fixCredits}x kredit` : ' ';

  return (
    `<blockquote>` +
    `✦ <b>𝗩𝗜𝗣 𝗠𝗘𝗡𝗨</b> : ${esc(uname)}\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `🤖 Bot     : v${BOT_VERSION} by ${BOT_CREATOR}\n` +
    `\n` +
    `👥 User    : ${pubStats.users.toLocaleString('id-ID')}\n` +
    `💎 Premium : ${pubStats.premium.toLocaleString('id-ID')}\n` +
    `🛒 Transaksi: ${pubStats.trx.toLocaleString('id-ID')}\n` +
    `\n` +
    `🎭 Role    : ${roleLabel}\n` +
    `⚡ Akses   : ${accessLabel}\n` +
    (ownSmtp ? `📧 Sender  : ✅ Aktif\n` : `📧 Sender  : ➕ Belum ada\n`) +
    `📡 Sender WA: ${waStatus}\n` +
    `💰 Saldo   : ${rupiah(saldo)}\n` +
    `\n` +
    `🔗 Referral: ${stats.inviteCount} orang  |  +${stats.totalEarned}x Fix\n` +
    `\n` +
    `<i>Pilih menu di bawah untuk mulai</i>` +
    `</blockquote>`
  );
}

// ═══════════════════════════════════════════
//  /start : WELCOME WITH KEYBOARD BUTTONS
// ═══════════════════════════════════════════
bot.command('start', async (ctx) => {
  const payload = ctx.message.text.split(' ')[1] || '';
  if (payload.startsWith('ref')) {
    const referrerId = parseInt(payload.slice(3));
    if (referrerId && referrerId !== ctx.from.id) {
      const rewarded = processReferral(ctx.from.id, referrerId);
      if (rewarded) {
        try {
          await sendRichTelegramMessage(referrerId,
            `<blockquote>🎉 <b>REFERRAL BERHASIL!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
            `✅ <a href="tg://user?id=${ctx.from.id}">${esc(ctx.from.first_name || String(ctx.from.id))}</a> bergabung via link kamu!\n` +
            `🎁 Hadiah: +${REFERRAL_FIX_CREDITS}x Fix Merah\n⏰ ${nowId()}\n\n` +
            `💡 Bonus saldo jika mereka beli premium!\n/start untuk cek saldo.</blockquote>`,
            { parse_mode: 'HTML' });
        } catch {}
        await ctx.reply(
          `<blockquote>🎉 Kamu bergabung via referral!\nOwner mendapat +${REFERRAL_FIX_CREDITS}x Fix Merah.</blockquote>`,
          { parse_mode: 'HTML' });
      }
    }
  }
  if (!await requireJoined(ctx)) return;

  // 1) sapaan singkat + keyboard bawah (supaya tombol pintasan tetap ada)
  const uname = ctx.from.username ? `@${ctx.from.username}` : (ctx.from.first_name || 'amigo');
  await ctx.reply(
    `👋 Hola ${esc(uname)}, bienvenido al bot fix${BOT_BRAND ? ` de ${esc(BOT_BRAND.toLowerCase())}` : ''}.`,
    { parse_mode: 'HTML', ...startKeyboard() }
  );
  // 2) menu VIP langsung muncul (user, premium, transaksi, saldo, dll)
  await sendVipMenu(ctx);
});

// ═══════════════════════════════════════════
//  KEYBOARD BUTTON HANDLERS
// ═══════════════════════════════════════════

// [ AKSES VIP ] : buka menu VIP (fix, buy prem, reward)
// Menu VIP lengkap: foto (kalau ada), statistik bot, data akun user, dan tombol menu utama
async function sendVipMenu(ctx) {
  const text = buildStartText(ctx);
  const kb = mainMenuKeyboard(ctx.from.id);
  const image = VIP_IMAGE_URL || START_IMAGE_URL;
  if (image) {
    try {
      await ctx.replyWithPhoto(image, { caption: text, parse_mode: 'HTML', ...kb });
      return;
    } catch {}
  }
  await ctx.reply(text, { parse_mode: 'HTML', ...kb });
}

bot.hears('🔥 𝗔𝗞𝗦𝗘𝗦 𝗩𝗜𝗣', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  await sendVipMenu(ctx);
});

// [ BUY PREM ] : keyboard button buka menu beli premium
bot.hears('📊 𝗖𝗘𝗞 𝗕𝗜𝗢', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  if (!getWaSock()) {
    return sendRichTelegramMessage(ctx.chat.id, CEKBIO_OFFLINE(), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[btn('« Kembali', 'menu_main', 'danger')]] },
      loadingText: 'Memuat Cek Bio',
    });
  }
  if (cekbioBusy.has(String(uid))) {
    return sendRichTelegramMessage(ctx.chat.id,
      `<blockquote>⏳ <b>CEK BIO MASIH BERJALAN</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
Selesaikan proses sebelumnya dulu.</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('🏠 MENU UTAMA', 'menu_main', 'danger')]] }, loadingText: 'Memuat Cek Bio' }
    );
  }
  cekbioState.set(String(uid), { chatId: ctx.chat.id });
  return sendRichTelegramMessage(ctx.chat.id, CEKBIO_PROMPT(), {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [
      [btn('📡 STATUS SENDER', 'cekbio_monitor', 'primary')],
      [btn('❌ BATAL', 'cekbio_cancel', 'danger')],
    ]},
    loadingText: 'Memuat Cek Bio',
  });
});

bot.hears('💰 𝗕𝗨𝗬 𝗣𝗥𝗘𝗠', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const pricing = loadPricing();
  const promo = getPromo();
  let promoText = '';
  if (promo.active && promo.discount) {
    promoText = `\n🔥 <b>PROMO AKTIF: DISKON ${promo.discount}%!</b>\n`;
  }
  let t = `<blockquote>💰 <b>BUY PREMIUM</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬${promoText}\n`;
  for (const k of Object.keys(pricing)) {
    const p = pricing[k];
    const effectivePrice = getEffectivePrice(p.amount);
    const priceStr = promo.active && promo.discount ? `<s>${rupiah(p.amount)}</s> → <b>${rupiah(effectivePrice)}</b>` : rupiah(p.amount);
    t += `📦 <b>${esc(p.label)}</b>\n   💰 ${priceStr}\n   ⏱ ${hoursLabel(p.hours)}\n\n`;
  }
  t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih paket:</blockquote>`;
  const rows = Object.entries(pricing).map(([k, p]) => {
    const ep = getEffectivePrice(p.amount);
    return [btn(`${esc(p.label)} : ${rupiah(ep)}`, `buyprem_${k}`, 'success')];
  });
  await ctx.reply(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
});

// [ CONTAC ] : keyboard button kontak admin
bot.hears('📞 𝗖𝗢𝗡𝗧𝗔𝗖', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  await ctx.reply(
    `<blockquote>📞 <b>KONTAK ADMIN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nHubungi admin untuk bantuan:\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
      ...(CONTACT_ADMIN_1 ? [[btnUrl('👤 Admin 1', CONTACT_ADMIN_1, 'primary')]] : []),
      ...(CONTACT_ADMIN_2 ? [[btnUrl('👤 Admin 2', CONTACT_ADMIN_2, 'primary')]] : []),
    ]}}
  );
});

// [ BAWA SENDER SENDIRI ] : user bisa add smtp sendiri + fix pakai sender sendiri
async function buildSenderMenuText(uid) {
  const smtps = getSmtps();
  const mySmtps = smtps.filter(s => s.ownerId === uid);
  const stats = readDb(SMTP_STATS_FILE, {});
  let statusText = '';
  if (mySmtps.length > 0) {
    statusText = `\n<code>┌─────────────────────────┐</code>\n`;
    mySmtps.forEach((s, i) => {
      const sent = (stats[s.user] || {}).sent || 0;
      statusText += `<code>  #${s.id} ${sensorEmail(s.user)}\n       ✉️ ${sent}x terkirim</code>\n`;
    });
    statusText += `<code>└─────────────────────────┘</code>\n`;
  } else {
    statusText = `\n⚠️ <i>Belum ada sender. Tambah dulu!</i>\n`;
  }
  return (
    `<blockquote>📧 <b>BAWA SENDER SENDIRI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Pakai Gmail kamu sendiri sebagai\nsender email banding WA!\n` +
    statusText +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📌 <b>Cara tambah sender:</b>\n` +
    `<code>/addsmtp email@gmail.com|app_password</code>\n\n` +
    `📌 <b>Cara App Password Google:</b>\n` +
    `1. myaccount.google.com\n` +
    `2. Keamanan → Verifikasi 2 Langkah → Aktif\n` +
    `3. App passwords → buat untuk Mail\n` +
    `4. Copy 16 karakter password tersebut\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`
  );
}

bot.hears('📧 𝗕𝗔𝗪𝗔 𝗦𝗘𝗡𝗗𝗘𝗥', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  const mySmtps = getSmtps().filter(s => s.ownerId === uid);
  // Show daily usage info for non-free-plus users
  const isFreePlus = hasFreePlus(uid) || isAdmin(uid);
  const dailyCount = getSenderDailyCount(uid);
  const dailyInfo = isFreePlus
    ? `\n✅ <b>FREE PLUS</b> : Fix sender bebas tanpa batas!\n`
    : `\n📊 Penggunaan hari ini: <b>${dailyCount}/${SENDER_DAILY_LIMIT}x</b>\n💡 Upgrade <b>FREE PLUS</b> (${rupiah(FREE_PLUS_PRICE)}) untuk bebas!\n`;
  const text = (await buildSenderMenuText(uid)).replace('</blockquote>', dailyInfo + '</blockquote>');
  const kb = { reply_markup: { inline_keyboard: [
    [btn('➕ Tambah Sender', 'sender_add_info', 'success')],
    ...(mySmtps.length > 0 ? [[btn('⚡ Fix Pakai Sender Saya', 'sender_do_fix', 'success')]] : []),
    ...(!isFreePlus ? [[btn(`⬆️ Upgrade FREE PLUS : ${rupiah(FREE_PLUS_PRICE)}`, 'buyprem_free_plus', 'primary')]] : []),
    ...(mySmtps.length > 0 ? [
      [btn('📊 Status Sender', 'sender_status', 'primary'), btn('🗑 Hapus Sender', 'sender_list_del', 'danger')],
    ] : []),
  ]}};
  try {
    await ctx.replyWithPhoto(VIP_IMAGE_URL, {
      caption: text,
      parse_mode: 'HTML',
      ...kb,
    });
  } catch {
    await ctx.reply(text, { parse_mode: 'HTML', ...kb });
  }
});

bot.action('sender_add_info', async (ctx) => {
  await safeAnswer(ctx);
  await ctx.reply(
    `<blockquote>➕ <b>TAMBAH SENDER GMAIL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Kirim perintah berikut:\n\n` +
    `<code>/addsmtp emailkamu@gmail.com|password_app_kamu</code>\n\n` +
    `Contoh:\n<code>/addsmtp john@gmail.com|abcd efgh ijkl mnop</code>\n\n` +
    `⚠️ Gunakan App Password, bukan password biasa!\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    { parse_mode: 'HTML' }
  );
});

bot.action('sender_do_fix', async (ctx) => {
  await safeAnswer(ctx);
  await ctx.reply(
    `<blockquote>⚡ <b>FIX PAKAI SENDER SENDIRI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Gunakan command /fix seperti biasa:\n\n` +
    `/fix 6281234567890\n` +
    `/fix 628xxx 628yyy (maks 5 nomor)\n\n` +
    `✅ Bot akan otomatis pakai sender kamu!</blockquote>`,
    { parse_mode: 'HTML' }
  );
});

bot.action('sender_status', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const mySmtps = getSmtps().filter(s => s.ownerId === uid);
  const stats = readDb(SMTP_STATS_FILE, {});
  let total = 0;
  let t = `<blockquote>📊 <b>STATUS SENDER KAMU</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  if (!mySmtps.length) {
    t += '⚠️ Belum ada sender milikmu.\n';
  } else {
    for (const s of mySmtps) {
      const sent = (stats[s.user] || {}).sent || 0;
      total += sent;
      t += `🆔 #${s.id} <code>${esc(sensorEmail(s.user))}</code>\n   ✉️ Total kirim: <b>${sent}x</b>\n\n`;
    }
    t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📊 Grand Total: <b>${total}x kirim</b>`;
  }
  t += `</blockquote>`;
  try {
    await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'sender_back', 'primary')]] } });
  } catch {
    await ctx.reply(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'sender_back', 'primary')]] } });
  }
});

bot.action('sender_list_del', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const mySmtps = getSmtps().filter(s => s.ownerId === uid);
  if (!mySmtps.length) return ctx.answerCbQuery('❌ Tidak ada sender milikmu.', { show_alert: true });
  const btns = mySmtps.map(s => [btn(`🗑 #${s.id} : ${sensorEmail(s.user)}`, `sender_del_id_${s.id}`, 'danger')]);
  btns.push([btn('🗑 Hapus Semua', 'sender_del_all', 'danger')]);
  btns.push([btn('« Kembali', 'sender_back', 'primary')]);
  const t = `<blockquote>🗑 <b>HAPUS SENDER</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih sender yang ingin dihapus:\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`;
  try {
    await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } });
  } catch {
    await ctx.reply(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } });
  }
});

bot.action(/^sender_del_id_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const id = parseInt(ctx.match[1]);
  const uid = ctx.from.id;
  const smtps = getSmtps();
  const target = smtps.find(s => s.id === id);
  if (!target) return ctx.answerCbQuery('❌ Sender tidak ditemukan.', { show_alert: true });
  if (target.ownerId !== uid && !isAdmin(uid)) return ctx.answerCbQuery('❌ Bukan sender kamu.', { show_alert: true });
  writeDb(SMTP_FILE, smtps.filter(s => s.id !== id));
  await ctx.answerCbQuery(`✅ Sender #${id} dihapus!`, { show_alert: true });
  const remaining = getSmtps().filter(s => s.ownerId === uid);
  if (!remaining.length) {
    const t = `<blockquote>✅ <b>TIDAK ADA SENDER TERSISA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nSemua sender kamu sudah dihapus.</blockquote>`;
    try { await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'sender_back', 'primary')]] } }); } catch {}
  } else {
    const btns = remaining.map(s => [btn(`🗑 #${s.id} : ${sensorEmail(s.user)}`, `sender_del_id_${s.id}`, 'danger')]);
    btns.push([btn('🗑 Hapus Semua', 'sender_del_all', 'danger')]);
    btns.push([btn('« Kembali', 'sender_back', 'primary')]);
    const t = `<blockquote>🗑 <b>HAPUS SENDER</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih sender yang ingin dihapus:\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`;
    try { await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } }); } catch {}
  }
});

bot.action('sender_del_all', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const smtps = getSmtps();
  const mySmtps = smtps.filter(s => s.ownerId === uid);
  if (!mySmtps.length) return ctx.answerCbQuery('❌ Tidak ada sender milikmu.', { show_alert: true });
  writeDb(SMTP_FILE, smtps.filter(s => s.ownerId !== uid));
  const t = `<blockquote>✅ <b>SENDER DIHAPUS SEMUA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🗑 ${mySmtps.length} sender milikmu telah dihapus.\n⏰ ${nowId()}</blockquote>`;
  try { await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'sender_back', 'primary')]] } }); } catch {
    await ctx.reply(t, { parse_mode: 'HTML' });
  }
});

bot.action('sender_back', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const mySmtps = getSmtps().filter(s => s.ownerId === uid);
  const text = await buildSenderMenuText(uid);
  const btns = [
    [btn('➕ Tambah Sender', 'sender_add_info', 'success')],
    ...(mySmtps.length > 0 ? [[btn('⚡ Fix Pakai Sender Saya', 'sender_do_fix', 'success')]] : []),
    ...(mySmtps.length > 0 ? [
      [btn('📊 Status Sender', 'sender_status', 'primary'), btn('🗑 Hapus Sender', 'sender_list_del', 'danger')],
    ] : []),
  ];
  try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } }); } catch {
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } });
  }
});

bot.action('sender_del_mine', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const mySmtps = getSmtps().filter(s => s.ownerId === uid);
  if (!mySmtps.length) return ctx.answerCbQuery('❌ Tidak ada sender milikmu.', { show_alert: true });
  const btns = mySmtps.map(s => [btn(`🗑 #${s.id} : ${sensorEmail(s.user)}`, `sender_del_id_${s.id}`, 'danger')]);
  btns.push([btn('🗑 Hapus Semua', 'sender_del_all', 'danger')]);
  btns.push([btn('« Kembali', 'sender_back', 'primary')]);
  const t = `<blockquote>🗑 <b>HAPUS SENDER</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih sender yang ingin dihapus:\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`;
  try {
    await ctx.editMessageText(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } });
  } catch {
    await ctx.reply(t, { parse_mode: 'HTML', reply_markup: { inline_keyboard: btns } });
  }
});

// [ OWNER ] : panel owner/admin atau info menu utama
bot.hears('👑 OWNER', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  if (isAdmin(ctx.from.id)) {
    await ctx.reply(buildStartText(ctx), { parse_mode: 'HTML', ...mainMenuKeyboard(ctx.from.id) });
  } else {
    await ctx.reply(
      `<blockquote>👑 <b>OWNER / ADMIN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      (DEVELOPER_URL ? `🔗 Developer: <a href="${DEVELOPER_URL}">Klik di sini</a>\n` : '') +
      (CHANNEL_LINK ? `📢 Channel : ${esc(CHANNEL_LINK)}\n` : '') +
      `🤖 Bot      : @${BOT_USERNAME}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `Untuk akses owner/admin hubungi developer.</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
        ...(DEVELOPER_URL ? [[btnUrl('👨‍💻 Hubungi Developer', DEVELOPER_URL, 'primary')]] : []),
        ...(CHANNEL_LINK ? [[btnUrl('📢 Join Channel', CHANNEL_LINK, 'primary')]] : []),
        ...(hasChannel3 ? [[btnUrl(`📢 ${CHANNEL_3_LABEL}`, CHANNEL_3_LINK, 'primary')]] : []),
      ]}}
    );
  }
});

// Backward compat: keep open_menu action for existing inline buttons still in chats
bot.action('open_menu', async (ctx) => {
  await safeAnswer(ctx);
  try { await ctx.deleteMessage(); } catch {}
  await ctx.reply(buildStartText(ctx), { parse_mode: 'HTML', ...mainMenuKeyboard(ctx.from.id) });
});

bot.action('menu_main', async (ctx) => {
  await safeAnswer(ctx);
  await editMenu(ctx, buildStartText(ctx), mainMenuKeyboard(ctx.from.id));
});

// ═══════════════════════════════════════════
//  MENU CALLBACKS : NAVIGASI UTAMA
// ═══════════════════════════════════════════

// ═══════════════════════════════════════════
//  DASHBOARD / RIWAYAT / ORDER / REFERRAL / PROFIL
// ═══════════════════════════════════════════
const orderSearchState = new Map();

function dashboardKeyboard() {
  return Markup.inlineKeyboard([
    [btn('🧾 RIWAYAT TRANSAKSI', 'menu_history', 'primary'), btn('🔎 CARI ORDER', 'menu_order_search', 'primary')],
    [btn('🎁 REFERRAL', 'menu_referral', 'success'), btn('👤 PROFIL', 'menu_profile', 'primary')],
    [btn('🔄 REFRESH', 'menu_dashboard', 'primary')],
    [btn('« Kembali', 'menu_main', 'danger')],
  ]);
}

bot.action('menu_dashboard', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  await editRichFeature(ctx, buildDashboardText(ctx.from.id), dashboardKeyboard(), 'Memuat Dashboard');
});

async function renderHistoryPage(ctx, page = 0, edit = true) {
  const uid = ctx.from.id;
  const all = getTransactionHistoryByUser(uid);
  const perPage = 6;
  const totalPages = Math.max(1, Math.ceil(all.length / perPage));
  const pg = Math.max(0, Math.min(Number(page) || 0, totalPages - 1));
  const slice = all.slice(pg * perPage, pg * perPage + perPage);

  let body = `<blockquote>🧾 <b>RIWAYAT TRANSAKSI</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
`;
  if (!all.length) {
    body += `Belum ada transaksi tersimpan.\n\nMulai dari <b>BUY PREM</b> untuk membuat transaksi.`;
  } else {
    body += slice.map((x, i) => `${i ? '\n' : ''}${historyEntryText(x)}`).join('\n');
    body += `\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nHalaman <b>${pg + 1}/${totalPages}</b> • Total <b>${all.length}</b>`;
  }
  body += `</blockquote>`;

  const nav = [];
  if (pg > 0) nav.push(btn('◀', `history_pg_${pg - 1}`, 'primary'));
  nav.push(btn('📊 Dashboard', 'menu_dashboard', 'primary'));
  if (pg < totalPages - 1) nav.push(btn('▶', `history_pg_${pg + 1}`, 'primary'));

  const kb = Markup.inlineKeyboard([
    nav,
    [btn('🔎 CARI ORDER', 'menu_order_search', 'primary')],
    [btn('« Kembali', 'menu_dashboard', 'danger')],
  ]);

  if (edit) await editRichFeature(ctx, body, kb, 'Memuat Riwayat');
  else await sendRichTelegramMessage(ctx.chat.id, body, { parse_mode: 'HTML', reply_markup: kb.reply_markup, loadingText: 'Memuat Riwayat' });
}

bot.action('menu_history', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  await renderHistoryPage(ctx, 0, true);
});

bot.action(/^history_pg_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  await renderHistoryPage(ctx, parseInt(ctx.match[1], 10), true);
});

bot.action('menu_order_search', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  orderSearchState.set(ctx.from.id, { chatId: ctx.chat.id, startedAt: Date.now() });
  await editRichFeature(
    ctx,
    `<blockquote>🔎 <b>CARI ORDER</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
Kirim <b>Order ID</b> yang mau dicari.

Contoh:
<code>ORD123456789ABC</code>

${isAdmin(ctx.from.id) ? '🛡 Admin dapat mencari order milik semua user.' : '🔐 Kamu hanya bisa melihat order milik akunmu.'}
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Ketik /cancel untuk membatalkan.</i></blockquote>`,
    Markup.inlineKeyboard([[btn('❌ BATAL', 'order_search_cancel', 'danger')], [btn('« Dashboard', 'menu_dashboard', 'primary')]]),
    'Memuat Pencarian Order'
  );
});

bot.action('order_search_cancel', async (ctx) => {
  await safeAnswer(ctx);
  orderSearchState.delete(ctx.from.id);
  await editRichFeature(
    ctx,
    `<blockquote>❌ <b>PENCARIAN DIBATALKAN</b></blockquote>`,
    Markup.inlineKeyboard([[btn('📊 Dashboard', 'menu_dashboard', 'primary')]]),
    'Memuat Pencarian Order'
  );
});

function findOrderForViewer(orderId, uid) {
  const key = String(orderId || '').trim().toUpperCase();
  if (!key) return null;

  const orders = getOrders();
  const pendingKey = Object.keys(orders).find(k => String(k).toUpperCase() === key);
  const pending = pendingKey ? orders[pendingKey] : null;

  if (pending && (isAdmin(uid) || String(pending.userId) === String(uid))) {
    return { ...pending, orderId: key, sourceType: 'pending' };
  }

  const found = getHistoryEntries().find(x => String(x?.orderId || '').toUpperCase() === key);
  if (found && (isAdmin(uid) || String(found.userId) === String(uid))) {
    return { ...found, sourceType: 'history' };
  }

  return null;
}

async function handleOrderSearchInput(ctx, rawOrderId) {
  const uid = ctx.from.id;
  const orderId = String(rawOrderId || '').trim().replace(/\s+/g, '');
  orderSearchState.delete(uid);

  const result = findOrderForViewer(orderId, uid);
  if (!result) {
    return sendRichTelegramMessage(ctx.chat.id,
      `<blockquote>❌ <b>ORDER TIDAK DITEMUKAN</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🆔 Pencarian: <code>${esc(orderId || '-')}</code>

Order tidak ada, atau kamu tidak punya akses melihat order tersebut.</blockquote>`,
      {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[btn('🔎 CARI LAGI', 'menu_order_search', 'primary'), btn('📊 Dashboard', 'menu_dashboard', 'primary')]] },
        loadingText: 'Memuat Data Order'
      }
    );
  }

  const username = result.username ? ` @${esc(result.username)}` : '';
  const status = transactionStatusLabel(result.status || (result.sourceType === 'pending' ? 'PENDING' : 'PAID'));
  const created = result.createdAt ? new Date(result.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '-';
  const paid = result.paidAt ? new Date(result.paidAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : null;

  return sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>🔎 <b>DETAIL ORDER</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🆔 Order   : <code>${esc(result.orderId)}</code>
👤 User    : <a href="tg://user?id=${result.userId}">${result.userId}</a>${username}
📦 Produk  : <b>${esc(result.productLabel || result.productKey || '-')}</b>
💰 Nominal : <b>${rupiah(result.amount || 0)}</b>
⏱ Durasi  : ${esc(result.duration || getOrderDurationLabel(result.productKey || 'fix_1'))}
📌 Status  : <b>${status}</b>
💳 Gateway : ${esc(result.gateway || '-')}
⏰ Dibuat  : ${esc(created)}
${paid ? `✅ Dibayar : ${esc(paid)}\n` : ''}▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
${result.sourceType === 'pending' ? '⏳ Order masih menunggu pembayaran.' : '<i>Data diambil dari riwayat transaksi.</i>'}</blockquote>`,
    {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [
        [btn('🧾 RIWAYAT', 'menu_history', 'primary'), btn('📊 DASHBOARD', 'menu_dashboard', 'primary')],
        [btn('🔎 CARI LAGI', 'menu_order_search', 'primary')],
      ]},
      loadingText: 'Memuat Data Order'
    }
  );
}

bot.action('menu_referral', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  const stats = getRefStats(uid);
  const link = getRefLink(uid);
  const prem = getUserPrem(uid);

  await editRichFeature(
    ctx,
    `<blockquote>🎁 <b>REFERRAL KAMU</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🔗 Link:
<code>${esc(link)}</code>

👥 Berhasil Undang : <b>${stats.inviteCount} orang</b>
🎁 Kredit Didapat  : <b>${stats.totalEarned}x</b>
💰 Saldo Reward    : <b>${rupiah(getSaldo(uid))}</b>
${stats.referredBy ? `🤝 Diundang Oleh   : <code>${esc(stats.referredBy)}</code>\n` : ''}${prem.fix_credits ? `⚡ Kredit Tersedia  : <b>${prem.fix_credits}x</b>\n` : ''}▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Ajak teman lewat link di atas. Bonus pembelian premium masuk ke saldo reward.</i></blockquote>`,
    Markup.inlineKeyboard([
      [btn('📋 COPY LINK', 'ref_copy_link', 'primary')],
      [btnUrl('📤 BAGIKAN LINK', `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Yuk coba bot Fix Merah ini!')}`, 'success')],
      [btn('📊 Dashboard', 'menu_dashboard', 'primary')],
      [btn('« Kembali', 'menu_dashboard', 'danger')],
    ]),
    'Memuat Referral'
  );
});

bot.action('ref_copy_link', async (ctx) => {
  await safeAnswer(ctx);
  const link = getRefLink(ctx.from.id);
  await sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>🔗 <b>LINK REFERRAL</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<code>${esc(link)}</code></blockquote>`,
    {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [
        [{ text: '📋 Copy Link', copy_text: { text: link } }],
        [btn('« Kembali', 'menu_referral', 'danger')],
      ]},
      loadingText: 'Memuat Referral'
    }
  );
});

function buildProfileText(uid, ctx) {
  const user = readDb(USERS_FILE, []).find(x => String(x?.id) === String(uid));
  const prem = getUserPrem(uid);
  const smtps = getSmtps().filter(s => String(s?.ownerId) === String(uid));
  const st = getStoreStats(uid);

  let access = '❌ Tidak ada';
  if (prem.fix_permanent) access = '♾️ PERMANEN';
  else if (prem.free_plus) access = '⭐ FREE PLUS';
  else if (prem.fix_expires && prem.fix_expires > Date.now()) access = `⏱ ${fmtExpiry(prem.fix_expires)}`;
  else if (prem.fix_credits > 0) access = `⚡ ${prem.fix_credits}x kredit`;

  const joinedAt = user?.added_at ? new Date(user.added_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '-';
  const role = isOwner(uid) ? '👑 Owner' : isAdmin(uid) ? '🛡 Admin' : isPremium(uid) ? '⭐ Premium' : '👤 Free';
  const uname = ctx.from.username ? `@${esc(ctx.from.username)}` : '<i>tanpa username</i>';

  return `<blockquote>👤 <b>PROFIL AKUN</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🆔 ID           : <code>${uid}</code>
👤 Username     : ${uname}
📝 Nama         : ${esc(ctx.from.first_name || user?.first_name || '-')}
🎭 Role         : <b>${role}</b>
🔐 Akses Fix    : <b>${access}</b>
📧 Sender       : <b>${smtps.length}</b> sender
📡 Sender WA    : <b>${waOnlineCount() > 0 ? '🟢 Online' : '🔴 Offline'}</b>
💰 Saldo        : <b>${rupiah(getSaldo(uid))}</b>
⚡ Kredit Fix   : <b>${prem.fix_credits || 0}x</b>
🎁 Referral     : <b>${getRefStats(uid).inviteCount} orang</b>
🧾 Transaksi    : <b>${st.myTransactions}x</b>
💵 Total Belanja: <b>${rupiah(st.mySpent)}</b>
📅 Bergabung    : ${esc(joinedAt)}
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`;
}

bot.action('menu_profile', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  await editRichFeature(
    ctx,
    buildProfileText(ctx.from.id, ctx),
    Markup.inlineKeyboard([
      [btn('📊 Dashboard', 'menu_dashboard', 'primary'), btn('🎁 Referral', 'menu_referral', 'success')],
      [btn('🧾 Riwayat', 'menu_history', 'primary'), btn('🔎 Cari Order', 'menu_order_search', 'primary')],
      [btn('« Kembali', 'menu_dashboard', 'danger')],
    ]),
    'Memuat Profil'
  );
});

// Direct commands for the same features.
bot.command('dashboard', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  await sendRichTelegramMessage(ctx.chat.id, buildDashboardText(ctx.from.id), {
    parse_mode: 'HTML',
    reply_markup: dashboardKeyboard().reply_markup,
    loadingText: 'Memuat Dashboard'
  });
});

bot.command('history', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  await renderHistoryPage(ctx, 0, false);
});

bot.command('order', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const raw = ctx.message.text.replace(/^\/order(@\w+)?/i, '').trim();
  if (raw) return handleOrderSearchInput(ctx, raw);
  orderSearchState.set(ctx.from.id, { chatId: ctx.chat.id, startedAt: Date.now() });
  await sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>🔎 <b>CARI ORDER</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
Kirim Order ID yang mau dicari.

Contoh:
<code>ORD123456789ABC</code></blockquote>`,
    {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[btn('❌ BATAL', 'order_search_cancel', 'danger')]] },
      loadingText: 'Memuat Pencarian Order'
    }
  );
});

bot.command('profile', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  await sendRichTelegramMessage(ctx.chat.id, buildProfileText(ctx.from.id, ctx), {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [btn('📊 Dashboard', 'menu_dashboard', 'primary'), btn('🎁 Referral', 'menu_referral', 'success')],
        [btn('🧾 Riwayat', 'menu_history', 'primary'), btn('🔎 Cari Order', 'menu_order_search', 'primary')],
      ]
    },
    loadingText: 'Memuat Profil'
  });
});


bot.action('cekbio_monitor', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;

  const snap = cekbioLiveSnapshot();
  const active = snap.active;
  const last = snap.jobs.filter(j => !j.active).sort((a, b) => Number(b.finishedAt || 0) - Number(a.finishedAt || 0))[0];

  let body = `<blockquote>📡 <b>MONITOR CEK BIO</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🟢 Sender online : <b>${snap.senderOnline}/${snap.senderTotal}</b>
📥 Antrian       : <b>${cekbioPending}</b>
👷 Proses aktif  : <b>${active.length}</b>

`;

  if (active.length) {
    const j = active[0];
    const elapsed = Date.now() - Number(j.startedAt || Date.now());
    const pct = j.total ? Math.min(99, Math.floor((j.done / j.total) * 100)) : 0;
    const speed = elapsed > 1000 && j.done ? `${(j.done / (elapsed / 1000)).toFixed(1)}/dtk` : '-';
    body += `👤 User         : <code>${j.uid}</code>
📱 Target aktif  : <code>${j.current ? '+' + j.current : 'menyiapkan...'}</code>
📊 Progress      : <b>${j.done}/${j.total} (${pct}%)</b>
✅ Terdaftar     : <b>${j.reg}</b>
❌ Tidak         : <b>${j.miss}</b>
⚠️ Gagal         : <b>${j.fail}</b>
📌 Tahap         : <b>${esc(j.phase || '-')}</b>
⏱ Jalan         : <b>${fmtDur(elapsed)}</b>
⚡ Kecepatan     : <b>${speed}</b>
`;
  } else if (last) {
    const age = Date.now() - Number(last.finishedAt || Date.now());
    body += `Tidak ada proses aktif.

🕘 Cek terakhir : <b>${fmtDur(age)} lalu</b>
📱 Total        : <b>${last.total}</b>
✅ Terdaftar    : <b>${last.reg}</b>
❌ Tidak        : <b>${last.miss}</b>
⚠️ Gagal        : <b>${last.fail}</b>
`;
  } else {
    body += `Tidak ada proses CEK BIO yang lagi jalan.`;
  }

  body += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Refresh buat lihat status terbaru.</i></blockquote>`;

  await editRichFeature(
    ctx,
    body,
    Markup.inlineKeyboard([
      [btn('🔄 REFRESH', 'cekbio_monitor', 'primary')],
      [btn('📊 CEK BIO', 'menu_cekbio', 'success'), btn('🏠 MENU', 'menu_main', 'danger')],
    ]),
    'Memuat Monitoring'
  );
});

bot.action('menu_tools', async (ctx) => {
  await safeAnswer(ctx);
  await editMenu(ctx,
    `<blockquote>═══════[ 🛠 𝐓𝐎𝐎𝐋𝐒 ]═══════\n` +
    `┃ 𖠂 /addprem /delprem /listprem\n` +
    `┃ 𖠂 /addadmin /deladmin /listadmin\n` +
    `┃ 𖠂 /addsmtp /listsmtp /delsmtp\n` +
    `┃ 𖠂 /bc &lt;pesan / reply&gt;\n` +
    `┃ 𖠂 /info /uprice\n` +
    `┃ 𖠂 /b &lt;id&gt; &lt;alasan&gt; : ban\n` +
    `┃ 𖠂 /unb &lt;id&gt; : unban\n` +
    `┃ 𖠂 /listban : daftar ban\n` +
    `┃ 𖠂 /addsaldo /delsaldo\n` +
    `┃ 𖠂 /cr &lt;kode&gt; &lt;total&gt; &lt;hadiah&gt;\n` +
    `┃ 𖠂 /redem &lt;kode&gt; : klaim\n` +
    `┃ 𖠂 /listredem /delredem\n` +
    `┃ 𖠂 /status : total kirim SMTP\n` +
    `┃ 𖠂 /infc : panduan semua command\n` +
    `┃ 𖠂 /mtc &lt;alasan&gt; : maintenance\n` +
    `┃ 𖠂 /setpg sanpay|pakasir|hoose|manual : ganti gateway\n` +
    `═══════[ 𝗦𝘂𝗽 𝘅 𝗥𝗶𝘇𝘆 ]═══════</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_main', 'danger')]])
  );
});

bot.action('menu_fitur', async (ctx) => {
  await safeAnswer(ctx);
  await editMenu(ctx,
    `<blockquote>⚡ <b>FIX MERAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Fix nomor WA agar tidak aktif (merah).\n\n` +
    `📌 <b>Cara pakai:</b>\n/fix 6281234567890\n/fix 628xxx 628yyy (maks 5 nomor)\n\n` +
    `💡 Nomor boleh ada spasi, # atau - : otomatis dibersihkan!\n🧩 Setelah kirim nomor, kamu bisa pilih MT (5 pilihan) atau 🎲 acak.\n\n` +
    `📌 <b>Syarat akses:</b>\n• 💰 Beli via BUY PREM\n• 🔗 Ajak teman → dapat fix gratis!\n• 📱 Punya sender sendiri → bisa fix!</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_main', 'danger')]])
  );
});

// ═══════════════════════════════════════════
//  PAYMENT GATEWAY TOGGLE (OWNER ONLY)
// ═══════════════════════════════════════════
bot.action('menu_gateway', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  const gw = getPaymentGateway();
  await editMenu(ctx,
    `<blockquote>💳 <b>PAYMENT GATEWAY</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Gateway aktif: <b>${gwLabelOf(gw)}</b>\n\n` +
    `📌 Pakasir : QRIS via app.pakasir.com\n` +
    `📌 SanPay : QRIS via pay.sanpay.id\n` +
    `📌 Hoose : QRIS via qris.hoose.id\n` +
    `📌 Manual : QRIS pribadi, bukti TF di-ACC lewat WhatsApp\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Pilih gateway yang akan digunakan:</blockquote>`,
    Markup.inlineKeyboard([
      [btn(`${gw === 'pakasir' ? '✅' : '⬜'} Pakasir`, 'gw_set_pakasir', 'primary'), btn(`${gw === 'sanpay' ? '✅' : '⬜'} SanPay`, 'gw_set_sanpay', 'primary')],
      [btn(`${gw === 'hoose' ? '✅' : '⬜'} Hoose QRIS`, 'gw_set_hoose', 'primary'), btn(`${gw === 'manual' ? '✅' : '⬜'} Manual`, 'gw_set_manual', 'primary')],
      [btn('« Kembali', 'menu_main', 'danger')],
    ])
  );
});

bot.action('gw_set_pakasir', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  setPaymentGateway('pakasir');
  await ctx.answerCbQuery('✅ Gateway diubah ke Pakasir!', { show_alert: true });
  await ctx.editMessageText(
    `<blockquote>💳 <b>GATEWAY DIUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Sekarang menggunakan <b>Pakasir</b>\n⏰ ${nowId()}</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'menu_gateway', 'danger')]] } }
  );
  await notifyChannel(`<blockquote>💳 <b>PAYMENT GATEWAY DIUBAH</b>\nGateway aktif: <b>🔵 Pakasir</b>\n⏰ ${nowId()}</blockquote>`);
});

bot.action('gw_set_sanpay', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  setPaymentGateway('sanpay');
  await ctx.answerCbQuery('✅ Gateway diubah ke SanPay!', { show_alert: true });
  await ctx.editMessageText(
    `<blockquote>💳 <b>GATEWAY DIUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Sekarang menggunakan <b>SanPay (NeoPay)</b>\n⏰ ${nowId()}</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'menu_gateway', 'danger')]] } }
  );
  await notifyChannel(`<blockquote>💳 <b>PAYMENT GATEWAY DIUBAH</b>\nGateway aktif: <b>🟢 SanPay (NeoPay)</b>\n⏰ ${nowId()}</blockquote>`);
});

bot.action('gw_set_hoose', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  setPaymentGateway('hoose');
  const warn = HOOSE_API_KEY ? '' : '\n⚠️ API key Hoose belum diisi di config.js (HOOSE_API_KEY).';
  await ctx.answerCbQuery('✅ Gateway diubah ke Hoose QRIS!', { show_alert: true });
  await ctx.editMessageText(
    `<blockquote>💳 <b>GATEWAY DIUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Sekarang menggunakan <b>Hoose QRIS</b>${warn}\n⏰ ${nowId()}</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'menu_gateway', 'danger')]] } }
  );
  await notifyChannel(`<blockquote>💳 <b>PAYMENT GATEWAY DIUBAH</b>\nGateway aktif: <b>🟣 Hoose QRIS</b>\n⏰ ${nowId()}</blockquote>`);
});

bot.action('gw_set_manual', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  setPaymentGateway('manual');
  await ctx.answerCbQuery('✅ Gateway diubah ke Manual QRIS!', { show_alert: true });
  await ctx.editMessageText(
    `<blockquote>💳 <b>GATEWAY DIUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Sekarang menggunakan <b>Manual QRIS</b>\n📲 Bukti transfer di-ACC owner lewat WhatsApp.\n⏰ ${nowId()}</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('« Kembali', 'menu_gateway', 'danger')]] } }
  );
  await notifyChannel(`<blockquote>💳 <b>PAYMENT GATEWAY DIUBAH</b>\nGateway aktif: <b>🟠 Manual QRIS</b>\n⏰ ${nowId()}</blockquote>`);
});

// /setpg command (owner only)
bot.command('setpg', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const gw = ctx.message.text.split(/\s+/)[1]?.toLowerCase();
  if (!['pakasir', 'sanpay', 'hoose', 'manual'].includes(gw))
    return ctx.reply(`<blockquote>❌ Format: /setpg &lt;pakasir|sanpay|hoose|manual&gt;\nContoh: /setpg manual</blockquote>`, { parse_mode: 'HTML' });
  setPaymentGateway(gw);
  const label = gwLabelOf(gw);
  await ctx.reply(`<blockquote>✅ <b>GATEWAY DIUBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nAktif: <b>${label}</b>\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
  await notifyChannel(`<blockquote>💳 <b>PAYMENT GATEWAY DIUBAH</b>\nGateway aktif: <b>${label}</b>\n⏰ ${nowId()}</blockquote>`);
});

// ═══════════════════════════════════════════
//  MENU ADMIN AKSES
// ═══════════════════════════════════════════
bot.action('menu_admin_akses', async (ctx) => {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  await editMenu(ctx,
    `<blockquote>🔐 <b>ADMIN AKSES</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<b>Command yang tersedia:</b>

📢 /bc : Broadcast ke semua user
📌 /bcpin : Broadcast + auto pin
➕ /addprem &lt;id&gt; [hari|permanen] : Tambah premium user
📋 /listprem : List semua user premium
🚫 /b &lt;id&gt; &lt;alasan&gt; : Ban user
✅ /unb &lt;id&gt; : Unban user
🎫 /cr &lt;kode&gt; &lt;total&gt; &lt;hadiah&gt; : Buat kode
✏️ /editmt : Edit 5 MT Fix Merah
✏️ /editmtotp : Edit 5 MT Riset OTP
📋 /infc : Panduan semua command
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
<i>Tap kode untuk copy</i></blockquote>`,
    Markup.inlineKeyboard([
      [btn('📢 /bc : Broadcast', 'admin_help_bc', 'primary'), btn('📌 /bcpin : Pin BC', 'admin_help_bcpin', 'primary')],
      [btn('➕ /addprem', 'admin_help_addprem', 'primary'), btn('📋 /listprem', 'admin_help_listprem', 'primary')],
      [btn('🚫 /b : Ban', 'admin_help_b', 'danger'), btn('✅ /unb : Unban', 'admin_help_unb', 'success')],
      [btn('✏️ /editmt : MT Fix', 'editmt_open', 'primary'), btn('✏️ /editmtotp : MT OTP', 'editmtotp_open', 'primary')],
      [btn('« Kembali', 'menu_main', 'danger')],
    ])
  );
});

bot.action('admin_help_bc', async (ctx) => { await safeAnswer(ctx); await ctx.answerCbQuery('/bc <pesan> atau reply pesan lalu /bc', { show_alert: true }); });
bot.action('admin_help_bcpin', async (ctx) => { await safeAnswer(ctx); await ctx.answerCbQuery('/bcpin <pesan> atau reply pesan lalu /bcpin : broadcast + auto pin', { show_alert: true }); });
bot.action('admin_help_addprem', async (ctx) => { await safeAnswer(ctx); await ctx.answerCbQuery('/addprem <id> [hari|permanen] : contoh: /addprem 123456 1 atau /addprem 123456 permanen', { show_alert: true }); });
bot.action('admin_help_listprem', async (ctx) => { await safeAnswer(ctx); if (!isAdmin(ctx.from.id)) return; await sendListPremPage(ctx, 0, false); });
bot.action('admin_help_b', async (ctx) => { await safeAnswer(ctx); await ctx.answerCbQuery('/b <id> <alasan> : contoh: /b 123456 spam', { show_alert: true }); });
bot.action('admin_help_unb', async (ctx) => { await safeAnswer(ctx); await ctx.answerCbQuery('/unb <id> : contoh: /unb 123456', { show_alert: true }); });

// ═══════════════════════════════════════════
//  MENU REWAD : USER BIASA
// ═══════════════════════════════════════════
bot.action('menu_reward_user', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const saldo = getSaldo(uid);
  const stats = getRefStats(uid);
  const minWd = getMinWd();
  const rate = getRewardRate();
  const canWd = saldo >= minWd;
  const kb = Markup.inlineKeyboard([
    [btn('📊 Statistik Referral', 'reward_stats', 'primary')],
    ...(canWd ? [[btn('💸 Tarik Saldo (WD)', 'reward_wd_start', 'success')]] : []),
    [btn('ℹ️ Cara Kerja', 'reward_howto', 'primary')],
    [btn('« Kembali', 'menu_main', 'danger')],
  ]);
  await editMenu(ctx,
    `<blockquote>💸 <b>REWAD / REFERRAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `💰 Saldo     : <b>${rupiah(saldo)}</b>\n` +
    `👥 Total Ref : ${stats.inviteCount} orang\n` +
    `🎁 Fix Kredit: ${stats.totalEarned}x (lifetime)\n` +
    `📈 Rate Bonus: ${rate}% dari pembelian\n` +
    `💳 Min. WD   : ${rupiah(minWd)}\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    (canWd ? `✅ Saldo cukup untuk WD!\n` : `⚠️ Saldo belum cukup min. WD.\n`) +
    `\n🔗 Link Ref:\n<code>${esc(getRefLink(uid))}</code></blockquote>`, kb
  );
});

bot.action('reward_stats', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const stats = getRefStats(uid);
  const data = getRefData();
  const k = String(uid);
  const refs = data[k]?.referredUsers || [];
  let detail = '';
  if (refs.length > 0) {
    const users = readDb(USERS_FILE, []);
    refs.slice(0, 10).forEach((rid, i) => {
      const u = users.find(x => String(x.id) === rid);
      const name = u?.username ? `@${u.username}` : (u?.first_name || rid);
      detail += `${i+1}. <a href="tg://user?id=${rid}">${esc(name)}</a>\n`;
    });
    if (refs.length > 10) detail += `...dan ${refs.length-10} lainnya\n`;
  }
  await editMenu(ctx,
    `<blockquote>📊 <b>STATISTIK REFERRAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `👥 Total Undang : ${stats.inviteCount} orang\n` +
    `🎁 Fix Earned   : ${stats.totalEarned}x\n` +
    `💰 Saldo        : ${rupiah(getSaldo(uid))}\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    (detail ? `<b>Daftar referral:</b>\n${detail}` : `Belum ada referral.\n`) +
    `</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_reward_user', 'danger')]])
  );
});

bot.action('reward_howto', async (ctx) => {
  await safeAnswer(ctx);
  const rate = getRewardRate(); const minWd = getMinWd();
  await editMenu(ctx,
    `<blockquote>💡 <b>CARA KERJA REWARD</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n\n` +
    `<b>1. Bagikan Link Referral</b>\n` +
    `   Dapatkan link via tombol REWAD\n   Bagikan ke teman-temanmu\n\n` +
    `<b>2. Teman Join → Fix Merah Gratis</b>\n` +
    `   Setiap teman yang join via linkmu\n   → Kamu dapat <b>+${REFERRAL_FIX_CREDITS}x Fix Merah</b> gratis!\n\n` +
    `<b>3. Teman Beli Premium → Bonus Saldo</b>\n` +
    `   Jika teman yang kamu ajak beli premium:\n   → Kamu dapat <b>${rate}% dari nominal</b> beli\n\n` +
    `<b>4. Tarik Saldo (WD)</b>\n` +
    `   Min. WD : <b>${rupiah(minWd)}</b>\n` +
    `   Klik tombol WD → isi info rekening\n   → Owner proses manual\n\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `💡 Makin banyak ajak, makin besar reward!</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_reward_user', 'danger')]])
  );
});

const wdState = new Map();
bot.action('reward_wd_start', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id; const saldo = getSaldo(uid); const minWd = getMinWd();
  if (saldo < minWd) return editMenu(ctx, `❌ Saldo ${rupiah(saldo)} belum cukup min. ${rupiah(minWd)}.`, Markup.inlineKeyboard([[btn('« Kembali', 'menu_reward_user', 'danger')]]));
  wdState.set(uid, { step: 'method', amount: saldo });
  await editMenu(ctx,
    `<blockquote>💸 <b>TARIK SALDO</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `💰 Saldo kamu : <b>${rupiah(saldo)}</b>\n\n` +
    `Ketik info rekening dengan format:\n<code>BANK|NOMOR_REKENING|ATAS_NAMA</code>\n\nContoh:\n<code>BCA|1234567890|Budi Santoso</code></blockquote>`,
    Markup.inlineKeyboard([[btn('❌ Batal', 'menu_reward_user', 'danger')]])
  );
});

// ═══════════════════════════════════════════
//  MENU REWAD SETING : OWNER
// ═══════════════════════════════════════════
bot.action('menu_reward_admin', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  const rate = getRewardRate(); const minWd = getMinWd();
  const wdAll = getWdRequests();
  const pending = Object.values(wdAll).filter(w => w.status === 'pending').length;
  await editMenu(ctx,
    `<blockquote>🎁 <b>REWAD SETING</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📈 Rate Saldo  : <b>${rate}%</b> dari nominal beli\n` +
    `💳 Min. WD     : <b>${rupiah(minWd)}</b>\n` +
    `📋 WD Pending  : ${pending} request\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    Markup.inlineKeyboard([
      [btn('📈 UBAH RATE', 'rs_set_rate', 'primary')],
      [btn('💳 UBAH MIN WD', 'rs_set_minwd', 'primary')],
      [btn(`📋 PROSES WD${pending ? ` (${pending})` : ''}`, 'rs_proses_wd', 'primary')],
      [btn('💹 CEK HARGA SEKARANG', 'rs_cek_harga', 'primary')],
      [btn('« Kembali', 'menu_main', 'danger')],
    ])
  );
});

const rewardEditState = new Map();

bot.action('rs_set_rate', async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  rewardEditState.set(ctx.from.id, 'rate');
  await editMenu(ctx,
    `<blockquote>📈 <b>UBAH RATE REWARD</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nRate saat ini: <b>${getRewardRate()}%</b>\n\nKetik persentase baru (1-50):\nContoh: <code>10</code> = 10% dari nominal beli</blockquote>`,
    Markup.inlineKeyboard([[btn('« Batal', 'menu_reward_admin', 'danger')]])
  );
});

bot.action('rs_set_minwd', async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  rewardEditState.set(ctx.from.id, 'minwd');
  await editMenu(ctx,
    `<blockquote>💳 <b>UBAH MINIMAL WD</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nMin. WD saat ini: <b>${rupiah(getMinWd())}</b>\n\nKetik nominal minimum (dalam rupiah):\nContoh: <code>50000</code></blockquote>`,
    Markup.inlineKeyboard([[btn('« Batal', 'menu_reward_admin', 'danger')]])
  );
});

bot.action('rs_cek_harga', async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const rate = getRewardRate();
  const pricing = loadPricing();
  let t = `<blockquote>💹 <b>CEK KEUNTUNGAN SAAT INI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📈 Rate Reward: <b>${rate}%</b> dari nominal beli\n\n`;
  for (const k of Object.keys(pricing)) {
    const p = pricing[k];
    const bonus = Math.floor(p.amount * rate / 100);
    t += `📦 <b>${esc(p.label)}</b>\n   💰 Harga    : ${rupiah(p.amount)}\n   ⏱ Durasi   : ${hoursLabel(p.hours)}\n   🎁 Bonus Ref: <b>+${rupiah(bonus)}</b> (${rate}%)\n\n`;
  }
  t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n💡 Bonus masuk ke saldo referrer otomatis.</blockquote>`;
  await editMenu(ctx, t, Markup.inlineKeyboard([[btn('« Kembali', 'menu_reward_admin', 'danger')]]));
});

bot.action('rs_proses_wd', async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const all = getWdRequests();
  const pending = Object.entries(all).filter(([,w]) => w.status === 'pending');
  if (!pending.length) return editMenu(ctx, '📋 Tidak ada WD pending.', Markup.inlineKeyboard([[btn('« Kembali', 'menu_reward_admin', 'danger')]]));
  let txt = `<blockquote>📋 <b>WD PENDING (${pending.length})</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  pending.slice(0, 5).forEach(([wdId, w]) => {
    txt += `🆔 <code>${esc(wdId)}</code>\n👤 ${w.userId}${w.username ? ` @${esc(w.username)}` : ''}\n💰 ${rupiah(w.amount)}\n🏦 ${esc(w.method)}\n\n`;
  });
  txt += `</blockquote>`;
  const btns = pending.slice(0, 5).map(([wdId]) => [
    btn('✅ ACC', `wd_acc_${wdId}`, 'success'),
    btn('❌ TOLAK', `wd_rej_${wdId}`, 'danger'),
  ]);
  btns.push([btn('« Kembali', 'menu_reward_admin', 'danger')]);
  await editMenu(ctx, txt, Markup.inlineKeyboard(btns));
});

bot.action(/^wd_acc_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const wdId = ctx.match[1]; const all = getWdRequests(); const w = all[wdId];
  if (!w) return ctx.reply('❌ WD tidak ditemukan.');
  all[wdId].status = 'done'; all[wdId].processedAt = Date.now();
  const cur = getUserPrem(w.userId);
  setUserPrem(w.userId, { saldo: Math.max(0, (cur.saldo || 0) - w.amount) });
  saveWdRequests(all);
  try {
    await sendRichTelegramMessage(w.userId,
      `<blockquote>✅ <b>WD DISETUJUI!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n💰 Jumlah : <b>${rupiah(w.amount)}</b>\n🏦 Ke      : ${esc(w.method)}\n⏰ Waktu  : ${nowId()}\n\nSilakan cek rekening kamu!</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  await notifyChannel(
    '<blockquote>💸 <b>WITHDRAW DISETUJUI!</b>\n' +
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '👤 User   : <a href="tg://user?id='+w.userId+'">'+w.userId+'</a>' + (w.username ? ' @'+esc(w.username) : '') + '\n' +
    '💰 Jumlah : <b>'+rupiah(w.amount)+'</b>\n' +
    '🏦 Ke     : '+esc(w.method)+'\n' +
    '✅ Status : <b>DIPROSES</b>\n' +
    '⏰ Waktu  : '+nowId()+'\n' +
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>'
  );
  try { await ctx.editMessageText(`✅ WD <code>${esc(wdId)}</code> di-ACC. Saldo dikurangi.`, { parse_mode: 'HTML' }); } catch {}
});

bot.action(/^wd_rej_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const wdId = ctx.match[1]; const all = getWdRequests(); const w = all[wdId];
  if (!w) return ctx.reply('❌ WD tidak ditemukan.');
  all[wdId].status = 'rejected'; all[wdId].processedAt = Date.now();
  saveWdRequests(all);
  try {
    await sendRichTelegramMessage(w.userId,
      `<blockquote>❌ <b>WD DITOLAK</b>\n💰 ${rupiah(w.amount)}\nHubungi owner untuk info lebih lanjut.</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  try { await ctx.editMessageText(`❌ WD <code>${esc(wdId)}</code> ditolak.`, { parse_mode: 'HTML' }); } catch {}
});

// ═══════════════════════════════════════════
//  BUY PREMIUM
// ═══════════════════════════════════════════
function priceLine(key) {
  const p = loadPricing()[key];
  const dur = p.permanent ? '♾️ Permanen' : hoursLabel(p.hours);
  const ep = getEffectivePrice(p.amount);
  const promo = getPromo();
  const priceStr = (promo.active && promo.discount && ep !== p.amount)
    ? `${rupiah(ep)} (disc ${promo.discount}%)`
    : rupiah(p.amount);
  return `${esc(dur)} : ${priceStr}`;
}
bot.action('menu_buyprem', async (ctx) => {
  await safeAnswer(ctx);
  const pricing = loadPricing();
  const gw = getPaymentGateway();
  const gwBadge = gwShortOf(gw);
  const kb = Markup.inlineKeyboard([
    [btn(priceLine('fix_1'),    'pay_fix_1',    'success')],
    [btn(priceLine('fix_5'),    'pay_fix_5',    'success')],
    [btn(priceLine('fix_15'),   'pay_fix_15',   'success')],
    [btn(priceLine('fix_28'),   'pay_fix_28',   'success')],
    [btn(priceLine('fix_perm'), 'pay_fix_perm', 'success')],
    [btn('« Kembali', 'menu_main', 'danger')],
  ]);
  let details = `<blockquote>══════[ 💰 𝐁𝐔𝐘 𝐏𝐑𝐄𝐌𝐈𝐔𝐌 ]══════\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  for (const k of Object.keys(pricing)) {
    const p = pricing[k];
    details += `${p.permanent ? '♾️' : '⏱'} <b>${esc(p.label)}</b> : ${rupiah(p.amount)}\n`;
  }
  details += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${gw === 'manual' ? '📲 Bayar via QRIS, lalu kirim bukti transfer.\n💳 Metode: <b>' + gwBadge + '</b>\n✅ Akses aktif setelah admin ACC!\n' : '📲 Pembayaran via QRIS otomatis.\n💳 Gateway: <b>' + gwBadge + '</b>\n✅ Akses aktif langsung setelah bayar!\n'}</blockquote>`;
  await editMenu(ctx, details, kb);
});

// ═══════════════════════════════════════════
//  PAKASIR PAYMENT
// ═══════════════════════════════════════════
const pendingPayments = new Map();

async function pakasirCreate(orderId, amount) {
  const res = await axios.post(`${PAKASIR_BASE}/api/transactioncreate/qris`,
    { project: PAKASIR_SLUG, order_id: orderId, amount, api_key: PAKASIR_API_KEY },
    { headers: { 'Content-Type': 'application/json' }, timeout: 20000 });
  return res.data;
}
async function pakasirCheck(orderId, amount) {
  const res = await axios.get(
    `${PAKASIR_BASE}/api/transactiondetail?project=${encodeURIComponent(PAKASIR_SLUG)}&amount=${amount}&order_id=${encodeURIComponent(orderId)}&api_key=${PAKASIR_API_KEY}`,
    { timeout: 15000 });
  return res.data;
}
async function pakasirCancel(orderId, amount) {
  try {
    await axios.post(`${PAKASIR_BASE}/api/transactioncancel`,
      { project: PAKASIR_SLUG, order_id: orderId, amount, api_key: PAKASIR_API_KEY },
      { headers: { 'Content-Type': 'application/json' }, timeout: 15000 });
  } catch {}
}

// ═══════════════════════════════════════════
// ═══════════════════════════════════════════
//  SANPAY (NEOPAY) PAYMENT : VERSI FINAL
// ═══════════════════════════════════════════

async function sanpayCreate(orderId, amount, customerName = 'Customer') {
  try {
    const response = await axios({
      method: 'post',
      url: `${SANPAY_BASE}/openapi.php?action=create_invoice`,
      data: {
        amount: amount,
        method: 'QRIS',
        type: 'qris',
        mitra_reference: orderId,
        customer_name: customerName,
      },
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': SANPAY_API_KEY,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      timeout: 20000,
    });
    return response.data;
  } catch (error) {
    console.error('SanPay create error:', error.response?.data || error.message);
    throw error;
  }
}

async function sanpayCheck(orderId) {
  try {
    const response = await axios({
      method: 'get',
      url: `${SANPAY_BASE}/openapi.php?action=check_status&reference=${encodeURIComponent(orderId)}`,
      headers: {
        'X-API-KEY': SANPAY_API_KEY,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      timeout: 15000,
    });
    return response.data;
  } catch (error) {
    console.error('SanPay check error:', error.response?.data || error.message);
    throw error;
  }
}


// ═══════════════════════════════════════════
//  HOOSE QRIS (qris.hoose.id)
//  POST /api/qris  → transaction_id, final_amount, qris_string, qr_image, kedaluwarsa
//  GET  /api/qris/{transaction_id}/status → pending | paid | expired (late_payment: true kalau telat)
// ═══════════════════════════════════════════
async function hooseCreate(orderId, amount) {
  if (!HOOSE_API_KEY) throw new Error('API key Hoose belum diisi (HOOSE_API_KEY di config.js).');
  const res = await axios.post(`${HOOSE_BASE}/api/qris`,
    { order_id: orderId, amount },
    { headers: { 'Content-Type': 'application/json', 'x-api-key': HOOSE_API_KEY }, timeout: 20000 });
  return res.data;
}
async function hooseStatus(transactionId) {
  if (!HOOSE_API_KEY || !transactionId) return null;
  const res = await axios.get(`${HOOSE_BASE}/api/qris/${encodeURIComponent(transactionId)}/status`,
    { headers: { 'x-api-key': HOOSE_API_KEY }, timeout: 15000 });
  return res.data;
}
// Respons bisa langsung datar atau dibungkus di properti "data": dua-duanya ditangani.
function hooseUnwrap(res) {
  if (res && typeof res.data === 'object' && res.data && !Array.isArray(res.data)) return res.data;
  return res || {};
}
function hooseIsPaid(res) { return String(hooseUnwrap(res).status ?? '').toLowerCase().trim() === 'paid'; }
function hooseExpiryMs(d) {
  const raw = d?.expired_at ?? d?.expires_at ?? d?.expire_at ?? d?.expiry ?? d?.expired;
  if (raw == null) return null;
  const n = Number(raw);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : new Date(raw).getTime();
  return Number.isFinite(ms) && ms > Date.now() ? ms : null;
}

function genOrderId(userId) {
  return `ORD${userId}${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2,5).toUpperCase()}`.slice(0, 32);
}

async function grantPremium(uid, productKey) {
  const p = loadPricing()[productKey]; if (!p) return;
  if (p.kind === 'fix') {
    if (p.permanent) {
      // Paket permanen benar-benar tanpa durasi expired.
      setUserPrem(uid, { fix_permanent: true, fix_expires: null });
    } else {
      const cur = getUserPrem(uid);
      const hours = Number(p.hours || 0);
      if (!hours || hours < 1) return;
      const base = (cur.fix_expires && cur.fix_expires > Date.now()) ? cur.fix_expires : Date.now();
      setUserPrem(uid, { fix_expires: base + hours * 3600 * 1000 });
    }
  }
  const referrerId = getReferrerId(uid);
  if (referrerId && !isAdmin(parseInt(referrerId))) {
    const rate = getRewardRate();
    const bonus = Math.floor(p.amount * rate / 100);
    if (bonus > 0) {
      addSaldo(parseInt(referrerId), bonus);
      try {
        await sendRichTelegramMessage(parseInt(referrerId),
          `<blockquote>💰 <b>BONUS SALDO REWARD!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
          `🎉 Teman yang kamu ajak beli premium!\n` +
          `💸 Bonus saldo: <b>+${rupiah(bonus)}</b> (${rate}%)\n` +
          `💰 Saldo kamu: <b>${rupiah(getSaldo(parseInt(referrerId)))}</b>\n⏰ ${nowId()}</blockquote>`,
          { parse_mode: 'HTML' });
      } catch {}
    }
  }
}


const finalizingPayments = new Set();

function isPaidStatusValue(v) {
  const s = String(v ?? '').toLowerCase().trim();
  return ['paid', 'success', 'successful', 'completed', 'complete', 'settlement', 'settled', 'berhasil', 'sukses'].includes(s);
}

function isPaidResponse(res) {
  if (!res || typeof res !== 'object') return false;
  const candidates = [
    res.status,
    res.message,
    res?.transaction?.status,
    res?.payment?.status,
    res?.data?.status,
    res?.data?.transaction_status,
    res?.data?.payment_status,
    res?.data?.invoice_status,
    res?.invoice?.status,
    res?.result?.status,
  ];
  return candidates.some(isPaidStatusValue);
}

async function checkOrderPaid(orderId, pay) {
  try {
    const gateway = pay?.gateway || getPaymentGateway();
    if (gateway === 'manual') return false;
    if (gateway === 'sanpay') {
      const det = await sanpayCheck(orderId);
      return isPaidResponse(det);
    }
    if (gateway === 'hoose') {
      if (!pay?.gwRef) return false;
      return hooseIsPaid(await hooseStatus(pay.gwRef));
    }
    // Pakasir transactiondetail wajib pakai amount asli transaksi,
    // bukan total_payment yang sudah ditambah kode unik/fee.
    const checkAmount = pay?.checkAmount || pay?.baseAmount || pay?.amount;
    const det = await pakasirCheck(orderId, checkAmount);
    return isPaidResponse(det);
  } catch {
    return false;
  }
}

function getOrderDurationLabel(productKey) {
  const product = loadPricing()[productKey] || {};
  return hoursLabel(product?.hours ?? (product?.permanent ? null : 1));
}

async function finalizePaidOrder(orderId, pay, source = 'auto') {
  if (finalizingPayments.has(orderId)) return false;
  finalizingPayments.add(orderId);
  try {
    const saved = getOrders()[orderId] || pay;
    if (!saved) return false;

    if (pay?.intervalId) { try { clearInterval(pay.intervalId); } catch {} }
    pendingPayments.delete(orderId);
    deleteOrder(orderId);

    const productKey = saved.productKey || 'fix_1';
    const product = loadPricing()[productKey] || {};
    const duration = getOrderDurationLabel(productKey);
    const amount = saved.amount || product.amount || 0;
    const productLabel = saved.productLabel || product.label || productKey;

    upsertTransactionHistory(orderId, {
      userId: saved.userId,
      username: saved.username || null,
      amount,
      productKey,
      productLabel,
      duration,
      gateway: saved.gateway || getPaymentGateway(),
      status: 'PAID',
      createdAt: saved.createdAt || Date.now(),
      paidAt: Date.now(),
      source,
    });

    await grantPremium(saved.userId, productKey);

    if (saved.chatId && saved.msgId) {
      try { await bot.telegram.unpinChatMessage(saved.chatId, saved.msgId); } catch {}
      try { await bot.telegram.deleteMessage(saved.chatId, saved.msgId); } catch {}
    }

    try {
      const png = await generateReceiptPng({ orderId, productLabel, amount, duration, status: 'PAID', time: nowId(), username: saved.username });
      let msg;
      if (png && saved.chatId) {
        msg = await sendRichTelegramPhoto(saved.chatId, { source: png }, {
          __native: true,
          caption: `<blockquote>✅ <b>PEMBAYARAN BERHASIL!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📦 Produk : ${esc(productLabel)}\n⏱ Durasi : ${esc(duration)}\n🎉 Akses aktif otomatis!\n🆔 Order : <code>${esc(orderId)}</code></blockquote>`,
          parse_mode: 'HTML',
        });
      } else if (saved.chatId) {
        msg = await sendRichTelegramMessage(saved.chatId, `<blockquote>✅ <b>PEMBAYARAN BERHASIL!</b>\n📦 ${esc(productLabel)}\n⏱ ${esc(duration)}\n🎉 Akses aktif otomatis!</blockquote>`, { parse_mode: 'HTML' });
      }
      if (msg?.message_id && saved.chatId) { try { await bot.telegram.pinChatMessage(saved.chatId, msg.message_id, { disable_notification: true }); } catch {} }
    } catch {}

    await notifyTrxSuccess(saved.userId, saved.username, productLabel, amount, orderId, duration);

    try {
      await sendRichTelegramMessage(OWNER_ID,
        `<blockquote>✅ <b>${String(source).startsWith('manual') ? 'ORDER DI-ACC (WHATSAPP)' : 'ORDER AUTO PAID'}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n👤 User : <a href="tg://user?id=${saved.userId}">${saved.userId}</a>${saved.username ? ' @'+esc(saved.username) : ''}\n📦 Produk: ${esc(productLabel)}\n💰 Total : ${rupiah(amount)}\n🆔 Order : <code>${esc(orderId)}</code>\n🤖 Source: ${esc(source)}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch {}

    return true;
  } finally {
    setTimeout(() => finalizingPayments.delete(orderId), 15000);
  }
}

let savedPaymentCheckerStarted = false;
function startSavedPaymentChecker() {
  if (savedPaymentCheckerStarted) return;
  savedPaymentCheckerStarted = true;
  setInterval(async () => {
    const orders = getOrders();
    for (const [orderId, pay] of Object.entries(orders)) {
      if (!pay || finalizingPayments.has(orderId)) continue;
      if (pay.gateway === 'manual') continue; // order manual di-ACC owner lewat WhatsApp, bukan dicek ke gateway
      const paid = await checkOrderPaid(orderId, pay);
      if (paid) await finalizePaidOrder(orderId, pay, 'saved-checker');
      await new Promise(r => setTimeout(r, 700));
    }
  }, 15000);
}

bot.action(/^acc_order_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const orderId = ctx.match[1];
  const pay = pendingPayments.get(orderId) || getOrders()[orderId];
  if (!pay) { try { await ctx.editMessageText(`⚠️ Order tidak ditemukan.`); } catch {} return; }
  if (pay.intervalId) clearInterval(pay.intervalId);
  pendingPayments.delete(orderId); deleteOrder(orderId);
  await grantPremium(pay.userId, pay.productKey || 'fix_1');
  const product = loadPricing()[pay.productKey] || {};
  const duration = product.permanent ? '♾️ Permanen' : hoursLabel(product.hours ?? 1);
  upsertTransactionHistory(orderId, {
    userId: pay.userId,
    username: pay.username || null,
    amount: pay.amount || product.amount || 0,
    productKey: pay.productKey || 'fix_1',
    productLabel: pay.productLabel || product.label || pay.productKey || 'Produk',
    duration,
    gateway: pay.gateway || getPaymentGateway(),
    status: 'PAID',
    createdAt: pay.createdAt || Date.now(),
    paidAt: Date.now(),
    source: 'manual-acc',
  });
  if (pay.msgId) { try { await bot.telegram.deleteMessage(pay.chatId, pay.msgId); } catch {} }
  try { await ctx.editMessageText(`✅ <b>ACC</b>\n🆔 <code>${esc(orderId)}</code>\n👤 ${pay.userId} → ${duration}`, { parse_mode: 'HTML' }); } catch {}
  await notifyTrxSuccess(pay.userId, pay.username, pay.productLabel, pay.amount, orderId, duration);
});

bot.action(/^rej_order_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const orderId = ctx.match[1];
  const pay = pendingPayments.get(orderId) || getOrders()[orderId];
  if (!pay) { try { await ctx.editMessageText(`⚠️ Order tidak ditemukan.`); } catch {} return; }
  if (pay.intervalId) clearInterval(pay.intervalId);
  pendingPayments.delete(orderId); deleteOrder(orderId);
  upsertTransactionHistory(orderId, {
    userId: pay.userId,
    username: pay.username || null,
    amount: pay.amount || 0,
    productKey: pay.productKey || null,
    productLabel: pay.productLabel || null,
    gateway: pay.gateway || getPaymentGateway(),
    status: 'REJECTED',
    createdAt: pay.createdAt || Date.now(),
  });
  if (pay.msgId) { try { await bot.telegram.deleteMessage(pay.chatId, pay.msgId); } catch {} }
  try { await sendRichTelegramMessage(pay.chatId, `<blockquote>❌ <b>ORDER DITOLAK</b>\n🆔 <code>${esc(orderId)}</code></blockquote>`, { parse_mode: 'HTML' }); } catch {}
  if ((pay.gateway || 'pakasir') === 'pakasir') await pakasirCancel(orderId, pay.checkAmount || pay.amount);
  try { await ctx.editMessageText(`❌ Ditolak: <code>${esc(orderId)}</code>`, { parse_mode: 'HTML' }); } catch {}
});

let manualPay = null; // diisi lewat initManualPay() di dekat bot.catch

async function startPayment(ctx, productKey) {
  const product = loadPricing()[productKey]; if (!product) return ctx.reply('❌ Produk tidak ditemukan.');
  const userId = ctx.from.id; const username = ctx.from.username || null;
  const orderId = genOrderId(userId);
  const gateway = getPaymentGateway();
  if (gateway === 'manual') return manualPay.startManualPayment(ctx, productKey);

  // Terapkan harga promo jika aktif
  const effectiveAmount = getEffectivePrice(product.amount);

  let qrString = null;
  let totalAmount = effectiveAmount;
  let baseAmountForCheck = effectiveAmount;
  let expiredMs = Date.now() + 15 * 60 * 1000; // 15 menit default
  let gwRef = null; // id transaksi di gateway (dipakai Hoose untuk cek status)

  try {
    if (gateway === 'sanpay') {
      const res = await sanpayCreate(orderId, effectiveAmount, ctx.from.first_name || 'Customer');
      if (res?.status !== 'success' || !res?.data?.payment_code)
        return ctx.reply(`❌ SanPay error: ${res?.message || 'Respon tidak valid.'}`);
      qrString = res.data.payment_code;
      totalAmount = res.data.total_amount || effectiveAmount;
    } else if (gateway === 'hoose') {
      const res = await hooseCreate(orderId, effectiveAmount);
      const d = hooseUnwrap(res);
      if (!d?.qris_string || !d?.transaction_id)
        return ctx.reply(`❌ Hoose error: ${res?.message || res?.error || 'Respon tidak valid.'}`);
      qrString = d.qris_string;
      gwRef = d.transaction_id;
      totalAmount = Number(d.final_amount) || effectiveAmount;
      const exp = hooseExpiryMs(d);
      if (exp) expiredMs = exp;
    } else {
      const res = await pakasirCreate(orderId, effectiveAmount);
      const p = res?.payment;
      if (!p?.payment_number) return ctx.reply('❌ Respon Pakasir tidak valid.');
      qrString = p.payment_number;
      baseAmountForCheck = p.amount || effectiveAmount;
      totalAmount = p.total_payment || effectiveAmount;
      if (p.expired_at) expiredMs = new Date(p.expired_at).getTime();
    }
  } catch (e) {
    if (gateway === 'hoose' && e.response?.status === 402) {
      console.error('Hoose 402:', JSON.stringify(e.response?.data || {}));
      return ctx.reply(`❌ Gagal buat transaksi: saldo Hoose toko kamu tidak cukup. Owner perlu top up saldo di dashboard qris.hoose.id.`);
    }
    const d = e.response?.data;
    return ctx.reply(`❌ Gagal buat transaksi: ${(d && (d.message || d.error || d.detail)) || e.message}`);
  }

  const qrRaw = await qrcode.toBuffer(qrString, { width: 380, margin: 2, color: { dark: '#1e293b', light: '#f8fafc' } });
  const qrImg = await buildQrisCanvas(qrRaw, product.label, totalAmount, orderId);
  const duration = hoursLabel(product.hours);
  const gwBadge = gwShortOf(gateway);
  const expiredLocal = new Date(expiredMs).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

  const caption =
    `<blockquote>🔔 <b>PEMBAYARAN QRIS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📦 Produk : <b>${esc(product.label)}</b>\n⏱ Durasi : ${esc(duration)}\n` +
    `💰 Total  : <b>${rupiah(totalAmount)}</b>\n🆔 Order  : <code>${esc(orderId)}</code>\n` +
    `💳 Via    : ${gwBadge}\n` +
    `⏰ Expired: ${esc(expiredLocal)}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `📲 Scan QRIS di gambar • DANA / OVO / GOPAY / BANK\n🔄 Dicek otomatis tiap 5 detik.</blockquote>`;

  const sent = await ctx.replyWithPhoto({ source: qrImg }, {
    caption, parse_mode: 'HTML', __native: true,
    reply_markup: { inline_keyboard: [
      [btn('🔄 CEK STATUS PEMBAYARAN', `checkpay_${orderId}`, 'primary')],
      [btn('❌ BATAL BAYAR', `cancel_${orderId}`, 'danger')],
    ]}
  });
  try { await bot.telegram.pinChatMessage(sent.chat.id, sent.message_id, { disable_notification: false }); } catch {}
  await notifyQrisCreated(userId, username, product.label, totalAmount, orderId, gateway);
  const orderData = { userId, username, chatId: sent.chat.id, msgId: sent.message_id, amount: totalAmount, checkAmount: baseAmountForCheck, productKey, productLabel: product.label, duration, createdAt: Date.now(), gateway, gwRef };
  saveOrder(orderId, orderData);
  upsertTransactionHistory(orderId, {
    userId,
    username,
    amount: totalAmount,
    checkAmount: baseAmountForCheck,
    productKey,
    productLabel: product.label,
    duration,
    gateway,
    status: 'PENDING',
    createdAt: orderData.createdAt,
  });
  await notifyOwnerNewOrder(orderId, userId, username, product.label, totalAmount, duration);

  const timeLeft = expiredMs - Date.now();
  const maxPolls = Math.max(6, Math.min(360, Math.floor(timeLeft / 5000)));
  let polls = 0;
  const intervalId = setInterval(async () => {
    polls++;
    try {
      let paid = false;
      if (gateway === 'sanpay') {
        const det = await sanpayCheck(orderId);
        paid = det?.data?.status === 'PAID' || det?.status === 'PAID';
      } else if (gateway === 'hoose') {
        paid = hooseIsPaid(await hooseStatus(orderData.gwRef));
      } else {
        const det = await pakasirCheck(orderId, orderData.checkAmount || effectiveAmount);
        paid = isPaidResponse(det);
      }

      if (paid) {
        await finalizePaidOrder(orderId, { ...orderData, intervalId }, 'live-checker');
      } else if (polls >= maxPolls) {
        clearInterval(intervalId); pendingPayments.delete(orderId); deleteOrder(orderId);
        upsertTransactionHistory(orderId, {
          userId: orderData.userId,
          username: orderData.username || null,
          amount: orderData.amount || 0,
          productKey: orderData.productKey || null,
          productLabel: orderData.productLabel || null,
          duration: orderData.duration || duration,
          gateway: orderData.gateway || gateway,
          status: 'EXPIRED',
          createdAt: orderData.createdAt || Date.now(),
          expiredAt: Date.now(),
        });
        try { await ctx.telegram.unpinChatMessage(sent.chat.id, sent.message_id); } catch {}
        try { await ctx.telegram.deleteMessage(sent.chat.id, sent.message_id); } catch {}
        await ctx.reply(`⏰ Pembayaran <code>${esc(orderId)}</code> kadaluarsa.`, { parse_mode: 'HTML' });
        if (gateway === 'pakasir') await pakasirCancel(orderId, orderData.checkAmount || effectiveAmount);
      }
    } catch {}
  }, 5000);
  pendingPayments.set(orderId, { ...orderData, intervalId });
}

bot.action(/^pay_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!await requireJoined(ctx)) return;
  try { await ctx.deleteMessage(); } catch {}
  await startPayment(ctx, ctx.match[1]);
});

// Handler untuk tombol buyprem_X dari keyboard BUY PREM dan BAWA SENDER
bot.action(/^buyprem_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!await requireJoined(ctx)) return;
  try { await ctx.deleteMessage(); } catch {}
  await startPayment(ctx, ctx.match[1]);
});
bot.action(/^checkpay_(.+)$/, async (ctx) => {
  const orderId = ctx.match[1];
  const pay = pendingPayments.get(orderId) || getOrders()[orderId];
  if (!pay) {
    try { await ctx.answerCbQuery('⚠️ Order tidak ditemukan / sudah selesai.', { show_alert: true }); } catch {}
    return;
  }
  if (ctx.from?.id !== pay.userId && !isAdmin(ctx.from?.id)) {
    try { await ctx.answerCbQuery('❌ Ini bukan order kamu.', { show_alert: true }); } catch {}
    return;
  }
  try { await ctx.answerCbQuery('🔄 Mengecek status pembayaran...', { show_alert: false }); } catch {}
  const paid = await checkOrderPaid(orderId, pay);
  if (paid) {
    await finalizePaidOrder(orderId, pay, 'button-check');
    try { await ctx.answerCbQuery('✅ Pembayaran terdeteksi. Akses otomatis aktif.', { show_alert: true }); } catch {}
  } else {
    try { await ctx.answerCbQuery('⏳ Belum terdeteksi PAID. Kalau sudah transfer, tunggu sebentar lalu klik lagi.', { show_alert: true }); } catch {}
  }
});

bot.action(/^cancel_(.+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const orderId = ctx.match[1]; const pay = pendingPayments.get(orderId);
  try { await ctx.deleteMessage(); } catch {}
  if (pay) {
    clearInterval(pay.intervalId); pendingPayments.delete(orderId); deleteOrder(orderId);
    upsertTransactionHistory(orderId, {
      userId: pay.userId,
      username: pay.username || null,
      amount: pay.amount || 0,
      productKey: pay.productKey || null,
      productLabel: pay.productLabel || null,
      gateway: pay.gateway || getPaymentGateway(),
      status: 'CANCELLED',
      createdAt: pay.createdAt || Date.now(),
    });
    if ((pay.gateway || 'pakasir') === 'pakasir') await pakasirCancel(orderId, pay.checkAmount || pay.amount);
  }
  await ctx.reply(`❌ Pembayaran <code>${esc(orderId)}</code> dibatalkan.`, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  PREMIUM / ADMIN MGMT
// ═══════════════════════════════════════════
bot.command('addprem', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  if (!parts.length) return ctx.reply(`Format: /addprem <id> [hari|permanen]\nContoh: /addprem 123456789 1\nPermanen: /addprem 123456789 permanen`);
  const id = parseInt(parts[0]); if (!id) return ctx.reply('❌ ID harus angka.');
  const durRaw = String(parts[1] || parts[2] || '1').toLowerCase();
  if (['permanen', 'permanent', 'perm', 'p'].includes(durRaw)) {
    setUserPrem(id, { fix_permanent: true, fix_expires: null });
    return ctx.reply(`<blockquote>✅ <b>PREMIUM DITAMBAH</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🆔 User   : <code>${id}</code>
⏱ Durasi  : <b>♾️ PERMANEN</b>
👮 Admin  : ${ctx.from.id}
⏰ Waktu  : ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
  }
  const days = parseInt(durRaw || '1');
  if (!days || days < 1) return ctx.reply('❌ Durasi hari harus angka minimal 1, atau pakai permanen.');
  const cur = getUserPrem(id);
  const base = (cur.fix_expires && cur.fix_expires > Date.now()) ? cur.fix_expires : Date.now();
  setUserPrem(id, { fix_expires: base + days * 24 * 3600000 });
  ctx.reply(`<blockquote>✅ <b>PREMIUM DITAMBAH</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
🆔 User   : <code>${id}</code>
⏱ Durasi  : <b>${days} hari</b>
👮 Admin  : ${ctx.from.id}
⏰ Waktu  : ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
});
bot.command('delprem', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  const id = parseInt(parts[0]); const feature = (parts[1] || 'all').toLowerCase();
  ctx.reply(delUserPrem(id, feature) ? '✅ Dihapus.' : '❌ Tidak ditemukan.');
});

const LP_PAGE = 5;
async function sendListPremPage(ctx, page, edit = false) {
  const p = getPrem();
  const now = Date.now();
  for (const k of Object.keys(p)) {
    const u = p[k];
    const expiredTime = u.fix_expires && u.fix_expires < now && !u.fix_permanent;
    const noCredits = !u.fix_credits || u.fix_credits <= 0;
    const noSaldo = !u.saldo || u.saldo <= 0;
    if (expiredTime && noCredits && noSaldo) delete p[k];
  }
  setPrem(p);
  const keys = Object.keys(p);
  const total = keys.length;
  if (!total) {
    const msg = '📋 Tidak ada user premium aktif.';
    if (edit) { try { await ctx.editMessageText(msg); } catch { await ctx.reply(msg); } }
    else await ctx.reply(msg);
    return;
  }
  const totalPages = Math.ceil(total / LP_PAGE);
  const pg = Math.max(0, Math.min(page, totalPages - 1));
  const slice = keys.slice(pg * LP_PAGE, pg * LP_PAGE + LP_PAGE);
  let t = `<blockquote>📋 <b>PREMIUM AKTIF (${total})</b> : Hal. ${pg+1}/${totalPages}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  slice.forEach(k => {
    const u = p[k]; t += `🆔 ${k}\n`;
    if (u.fix_permanent) t += `   ♾️ Akses: PERMANEN\n`;
    else if (u.fix_expires) t += `   ⏱ Exp: ${fmtExpiry(u.fix_expires)}\n`;
    if (u.fix_credits) t += `   🔢 Kredit: ${u.fix_credits}x\n`;
    if (u.saldo) t += `   💰 Saldo: ${rupiah(u.saldo)}\n`;
    t += '\n';
  });
  t += `</blockquote>`;
  const nav = [];
  if (pg > 0) nav.push(btn('◀', `lp_pg_${pg-1}`, 'primary'));
  if (pg < totalPages - 1) nav.push(btn('▶', `lp_pg_${pg+1}`, 'primary'));
  const kb = Markup.inlineKeyboard(nav.length ? [nav] : []);
  if (edit) { try { await ctx.editMessageText(t, { parse_mode: 'HTML', ...kb }); } catch { await ctx.reply(t, { parse_mode: 'HTML', ...kb }); } }
  else await ctx.reply(t, { parse_mode: 'HTML', ...kb });
}
bot.command('listprem', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin.');
  await sendListPremPage(ctx, 0, false);
});
bot.action(/^lp_pg_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isAdmin(ctx.from.id)) return;
  await sendListPremPage(ctx, parseInt(ctx.match[1]), true);
});

bot.command('addadmin', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const id = parseInt(ctx.message.text.split(/\s+/)[1]); if (!id) return ctx.reply('❌ /addadmin <id>');
  const list = readDb(ADMIN_FILE, []);
  if (list.includes(id)) return ctx.reply(`ℹ️ ${id} sudah admin.`);
  list.push(id); writeDb(ADMIN_FILE, list); ctx.reply(`✅ ${id} jadi admin.`);
});
bot.command('deladmin', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const id = parseInt(ctx.message.text.split(/\s+/)[1]); if (!id) return ctx.reply('❌ /deladmin <id>');
  const list = readDb(ADMIN_FILE, []);
  if (!list.includes(id)) return ctx.reply(`ℹ️ ${id} bukan admin.`);
  writeDb(ADMIN_FILE, list.filter(x => x !== id)); ctx.reply('✅ Dihapus dari admin.');
});
bot.command('listadmin', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin.');
  const owners = readDb(OWNERS_FILE, [OWNER_ID]); const list = readDb(ADMIN_FILE, []);
  let t = '📋 OWNER:\n'; owners.forEach(id => t += `👑 ${id}\n`);
  t += `\n📋 ADMIN (${list.length}):\n`; if (!list.length) t += '(kosong)\n'; else list.forEach(id => t += `${id}\n`);
  ctx.reply(t);
});

// ═══════════════════════════════════════════
//  BAN / UNBAN COMMANDS
// ═══════════════════════════════════════════
bot.command('b', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  const targetId = parseInt(parts[0]);
  if (!targetId) return ctx.reply(`<blockquote>❌ Format: /b &lt;id&gt; &lt;alasan&gt;\nContoh: /b 123456789 spam</blockquote>`, { parse_mode: 'HTML' });
  if (isOwner(targetId)) return ctx.reply('❌ Tidak bisa ban owner.');
  const reason = parts.slice(1).join(' ') || 'Tidak ada alasan';
  banUser(targetId, reason, ctx.from.id);
  try {
    await sendRichTelegramMessage(targetId,
      `<blockquote>🚫 <b>KAMU DIBLOKIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📋 Alasan: ${esc(reason)}\n⏰ ${nowId()}\n\nHubungi admin jika ada kesalahan.</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  await ctx.reply(
    `<blockquote>🚫 <b>USER DIBLOKIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 ID     : <a href="tg://user?id=${targetId}">${targetId}</a>\n📋 Alasan : ${esc(reason)}\n👮 Oleh   : ${ctx.from.id}\n⏰ Waktu  : ${nowId()}</blockquote>`,
    { parse_mode: 'HTML' });
  await notifyChannel(
    '<blockquote>🚫 <b>USER DIBLOKIR!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '🆔 Target : <a href="tg://user?id='+targetId+'">'+targetId+'</a>\n' +
    '📋 Alasan : '+esc(reason)+'\n' +
    '👮 Admin  : <a href="tg://user?id='+ctx.from.id+'">'+ctx.from.id+'</a>' + (ctx.from.username ? ' @'+esc(ctx.from.username) : '') + '\n' +
    '⏰ Waktu  : '+nowId()+'\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>'
  );
});

bot.command('unb', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const targetId = parseInt(ctx.message.text.split(/\s+/)[1]);
  if (!targetId) return ctx.reply(`<blockquote>❌ Format: /unb &lt;id&gt;</blockquote>`, { parse_mode: 'HTML' });
  if (!isBanned(targetId)) return ctx.reply(`ℹ️ User ${targetId} tidak dalam daftar ban.`);
  unbanUser(targetId);
  try {
    await sendRichTelegramMessage(targetId,
      `<blockquote>✅ <b>BLOKIR DICABUT</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nAkses kamu telah dipulihkan.\nKetik /start untuk mulai.</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  await ctx.reply(
    `<blockquote>✅ <b>USER DIUNBAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 ID    : <a href="tg://user?id=${targetId}">${targetId}</a>\n👮 Oleh  : ${ctx.from.id}\n⏰ Waktu : ${nowId()}</blockquote>`,
    { parse_mode: 'HTML' });
});

bot.command('listban', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const bans = getBans(); const keys = Object.keys(bans);
  if (!keys.length) return ctx.reply('📋 Tidak ada user yang diblokir.');
  let t = `<blockquote>🚫 <b>DAFTAR BAN (${keys.length})</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  keys.slice(0, 20).forEach(uid => {
    const b = bans[uid];
    t += `🆔 <a href="tg://user?id=${uid}">${uid}</a>\n   📋 ${esc(b.reason)}\n   ⏰ ${new Date(b.bannedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})}\n\n`;
  });
  if (keys.length > 20) t += `...dan ${keys.length - 20} lainnya\n`;
  t += `</blockquote>`;
  ctx.reply(t, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  /addsaldo : /delsaldo
// ═══════════════════════════════════════════
bot.command('addsaldo', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  const targetId = parseInt(parts[0]); const amount = parseInt(parts[1]);
  if (!targetId || isNaN(amount) || amount <= 0)
    return ctx.reply(`<blockquote>❌ Format: /addsaldo &lt;id&gt; &lt;jumlah&gt;\nContoh: /addsaldo 123456789 50000</blockquote>`, { parse_mode: 'HTML' });
  addSaldo(targetId, amount);
  const newSaldo = getSaldo(targetId);
  try {
    await sendRichTelegramMessage(targetId,
      `<blockquote>💰 <b>SALDO DITAMBAH!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n➕ Ditambah : <b>+${rupiah(amount)}</b>\n💰 Saldo Kini: <b>${rupiah(newSaldo)}</b>\n⏰ ${nowId()}</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  await ctx.reply(
    `<blockquote>✅ <b>SALDO DITAMBAH</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 User   : <a href="tg://user?id=${targetId}">${targetId}</a>\n➕ Tambah  : +${rupiah(amount)}\n💰 Saldo   : ${rupiah(newSaldo)}\n⏰ Waktu   : ${nowId()}</blockquote>`,
    { parse_mode: 'HTML' });
});

bot.command('delsaldo', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  const targetId = parseInt(parts[0]); const amount = parseInt(parts[1]);
  if (!targetId || isNaN(amount) || amount <= 0)
    return ctx.reply(`<blockquote>❌ Format: /delsaldo &lt;id&gt; &lt;jumlah&gt;\nContoh: /delsaldo 123456789 50000</blockquote>`, { parse_mode: 'HTML' });
  const curSaldo = getSaldo(targetId);
  const deduct = Math.min(amount, curSaldo);
  const newSaldo = curSaldo - deduct;
  setUserPrem(targetId, { saldo: newSaldo });
  try {
    await sendRichTelegramMessage(targetId,
      `<blockquote>💸 <b>SALDO DIKURANGI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n➖ Dikurangi : <b>-${rupiah(deduct)}</b>\n💰 Saldo Kini: <b>${rupiah(newSaldo)}</b>\n⏰ ${nowId()}</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  await ctx.reply(
    `<blockquote>✅ <b>SALDO DIKURANGI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 User   : <a href="tg://user?id=${targetId}">${targetId}</a>\n➖ Kurang  : -${rupiah(deduct)}\n💰 Saldo   : ${rupiah(newSaldo)}\n⏰ Waktu   : ${nowId()}</blockquote>`,
    { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  SMTP MGMT : OPEN TO ALL USERS (SENDER SENDIRI)
// ═══════════════════════════════════════════
function getSmtps() { return readDb(SMTP_FILE, []); }
function getUsableSmtps(uid) {
  const all = getSmtps();
  if (isAdmin(uid)) return all;
  // Premium users can use all smtps
  const u = getUserPrem(uid);
  const isPrem = u.fix_permanent || (u.fix_expires && u.fix_expires > Date.now()) || (u.fix_credits && u.fix_credits > 0);
  if (isPrem) return all;
  // Free users can only use their own smtp
  return all.filter(s => s.ownerId === uid);
}
let smtpRotateIdx = 0;

bot.command('addsmtp', async (ctx) => {
  // All users can add their own sender; admin adds to shared pool
  const text = ctx.message.text.replace(/^\/addsmtp(@\w+)?/, '').trim();
  const parts = text.split('|'); if (parts.length < 2) return ctx.reply('❌ Format: /addsmtp <gmail>|<app password>');
  const user = parts[0].trim(); const pass = parts.slice(1).join('|').trim();
  if (!user || !pass || !/.+@.+/.test(user)) return ctx.reply('❌ Email tidak valid.');
  const testMsg = await ctx.reply(`<blockquote>🔄 <b>TES KONEKSI IMAP...</b>\n📧 ${esc(user)}\n⏳ Mohon tunggu...</blockquote>`, { parse_mode: 'HTML' });
  let connected = false;
  try {
    const testClient = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false });
    await testClient.connect();
    await testClient.logout();
    connected = true;
  } catch {}
  if (!connected) {
    try { await ctx.telegram.editMessageText(testMsg.chat.id, testMsg.message_id, null,
      `<blockquote>❌ <b>KONEKSI GAGAL!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📧 ${esc(user)}\n⚠️ IMAP tidak bisa terhubung.\nPastikan:\n• Email & password benar\n• App Password aktif\n• IMAP diaktifkan di Gmail</blockquote>`,
      { parse_mode: 'HTML' }); } catch {}
    return;
  }
  const list = getSmtps(); const id = list.length ? Math.max(...list.map(s => s.id)) + 1 : 1;
  list.push({ id, user, pass, ownerId: ctx.from.id }); writeDb(SMTP_FILE, list);
  const isAdminUser = isAdmin(ctx.from.id);
  const typeLabel = isAdminUser ? '(Pool bersama)' : '(Sender pribadi)';
  try { await ctx.telegram.editMessageText(testMsg.chat.id, testMsg.message_id, null,
    `<blockquote>✅ <b>SENDER DITAMBAHKAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 ID  : #${id}\n📧 Email: ${esc(user)}\n🔌 IMAP : ✅ Terkoneksi\n📁 Tipe : ${typeLabel}\n\n${!isAdminUser ? '✨ Sekarang kamu bisa pakai /fix tanpa beli premium!' : ''}</blockquote>`,
    { parse_mode: 'HTML' }); } catch {}
});

const LS_PAGE = 5;
async function sendListSmtpPage(ctx, page, edit = false) {
  const list = isAdmin(ctx.from.id) ? getSmtps() : getSmtps().filter(s => s.ownerId === ctx.from.id);
  if (!list.length) {
    const msg = isAdmin(ctx.from.id)
      ? '📋 Belum ada SMTP. Tambah via /addsmtp.'
      : '📋 Belum ada sender milikmu. Tambah via /addsmtp.';
    if (edit) { try { await ctx.editMessageText(msg); } catch { await ctx.reply(msg); } } else await ctx.reply(msg); return;
  }
  const total = list.length;
  const totalPages = Math.ceil(total / LS_PAGE);
  const pg = Math.max(0, Math.min(page, totalPages - 1));
  const slice = list.slice(pg * LS_PAGE, pg * LS_PAGE + LS_PAGE);
  const title = isAdmin(ctx.from.id) ? `DAFTAR SMTP (${total})` : `SENDER MILIKKU (${total})`;
  let t = `<blockquote>📋 <b>${title}</b> : Hal. ${pg+1}/${totalPages}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  slice.forEach(s => {
    const ownerTag = isAdmin(ctx.from.id) ? `\n👤 owner: ${s.ownerId}` : '';
    t += `🆔 #${s.id}\n📧 <code>${esc(s.user)}</code>\n🔑 <code>${esc(s.pass)}</code>${ownerTag}\n\n`;
  });
  t += `</blockquote>`;
  const nav = [];
  if (pg > 0) nav.push(btn('◀', `ls_pg_${pg-1}`, 'primary'));
  if (pg < totalPages - 1) nav.push(btn('▶', `ls_pg_${pg+1}`, 'primary'));
  const kb = Markup.inlineKeyboard(nav.length ? [nav] : []);
  if (edit) { try { await ctx.editMessageText(t, { parse_mode: 'HTML', ...kb }); } catch { await ctx.reply(t, { parse_mode: 'HTML', ...kb }); } }
  else await ctx.reply(t, { parse_mode: 'HTML', ...kb });
}
bot.command('listsmtp', async (ctx) => {
  await sendListSmtpPage(ctx, 0, false);
});
bot.action(/^ls_pg_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  await sendListSmtpPage(ctx, parseInt(ctx.match[1]), true);
});
bot.command('delsmtp', async (ctx) => {
  const id = parseInt(ctx.message.text.split(/\s+/)[1]); if (!id) return ctx.reply('❌ /delsmtp <id>');
  const list = getSmtps();
  const target = list.find(s => s.id === id);
  if (!target) return ctx.reply(`❌ SMTP #${id} tidak ada.`);
  // Only admin or owner of the smtp can delete
  if (!isAdmin(ctx.from.id) && target.ownerId !== ctx.from.id)
    return ctx.reply('❌ Kamu tidak punya akses hapus sender ini.');
  writeDb(SMTP_FILE, list.filter(s => s.id !== id)); ctx.reply(`✅ SMTP #${id} dihapus.`);
});

// ═══════════════════════════════════════════
//  /fix : MAKS 5 NOMOR SEKALIGUS
// ═══════════════════════════════════════════
async function safeReact(ctx, emojis) {
  for (const e of emojis) {
    try {
      await ctx.telegram.callApi('setMessageReaction', {
        chat_id: ctx.chat.id, message_id: ctx.message.message_id,
        reaction: [{ type: 'emoji', emoji: e }], is_big: false,
      });
      await new Promise(r => setTimeout(r, 500));
    } catch {}
  }
}

const pendingFixReplies = new Map();
const fixLiveJobs = new Map(); // key -> live FIX status for /monitor
const pendingPhoneConfirm = new Map(); // uid → { nomor, chatId, textMsgId }

// ═══════════════════════════════════════════
//  BAILEYS WA SENDER POOL : owner yang pairing, semua user pakai buat Cek Bio
// ═══════════════════════════════════════════
// Kode pairing custom (harus 8 karakter A-Z / 0-9). Isi WA_PAIRING_CODE di config.js, kosong = kode acak dari WhatsApp.
const WA_PAIRING_CODE = (() => { const c = String(APP_CFG.WA_PAIRING_CODE ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return c.length === 8 ? c : ''; })();
const CEKBIO_MAX_PER_REQUEST = Number(process.env.CEKBIO_MAX || 1000);
const BAILEYS_LOG = {
  level: 'silent', trace: () => {}, debug: () => {}, info: () => {},
  warn: () => {}, error: () => {}, fatal: () => {}, child() { return this; },
};
const WA_SESSION_DIR = path.join(process.cwd(), 'sessions');
fs.mkdirSync(WA_SESSION_DIR, { recursive: true });

const waPool = new Map();      // nomor → { sock, status: 'connecting'|'connected'|'disconnected', stopped }
const waAddState = new Set();  // uid owner yang lagi diminta ngetik nomor sender
const cekbioState = new Map(); // String(uid) → { chatId } (nunggu daftar nomor)
const cekbioBusy = new Set();  // String(uid) yang lagi diproses
let waRoundRobin = 0;
let cekbioTail = Promise.resolve();
let cekbioPending = 0;
const cekbioLiveJobs = new Map(); // uid -> live job state for monitoring
const CEKBIO_MONITOR_TICK_MS = 1200;

function cekbioLiveSnapshot() {
  const jobs = [...cekbioLiveJobs.values()];
  const active = jobs.filter(j => j.active);
  const senderTotal = waPool.size;
  const senderOnline = waOnlineCount();
  return { jobs, active, senderTotal, senderOnline };
}

function normWaNumber(raw) {
  let n = String(raw ?? '').replace(/\D/g, '');
  if (n.startsWith('0')) n = '62' + n.slice(1);
  else if (n.startsWith('8')) n = '62' + n;
  return n;
}
function waSessionDir(number) { return path.join(WA_SESSION_DIR, `wa_${number}`); }
function maskNumber(n) { return n.length > 7 ? `${n.slice(0, 4)}****${n.slice(-3)}` : n; }

function stopWA(number, wipe = false) {
  const s = waPool.get(number);
  if (s) {
    s.stopped = true;
    try { s.sock.end(undefined); } catch {}
    waPool.delete(number);
  }
  if (wipe) { try { fs.rmSync(waSessionDir(number), { recursive: true, force: true }); } catch {} }
}

function waOnlineCount() {
  let c = 0;
  for (const s of waPool.values()) if (s.status === 'connected') c++;
  return c;
}

// Round-robin antar sender yang online
function getWaSock() {
  const alive = [...waPool.values()].filter(s => s.status === 'connected');
  if (!alive.length) return null;
  return alive[waRoundRobin++ % alive.length].sock;
}

// Baileys dipasang sebagai dependency OPSIONAL (package.json), jadi `npm install` tidak gagal total kalau
// salah satu tidak bisa dipasang. Urutan: alias utama, lalu baileys-pay (ourin-baileys).
async function importBaileys() {
  let lastErr;
  for (const name of ['@whiskeysockets/baileys', 'baileys-pay']) {
    try { return await import(name); } catch (e) { lastErr = e; }
  }
  throw new Error(`Library Baileys belum terpasang (${lastErr?.message || 'tidak ditemukan'}). Jalankan: npm install`);
}

async function connectWA(number, notifyChatId) {
  const baileys = await importBaileys();
  const makeWASocket = baileys.makeWASocket ?? (typeof baileys.default === 'function' ? baileys.default : baileys.default?.makeWASocket);
  const { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = baileys;

  stopWA(number);
  const { state, saveCreds } = await useMultiFileAuthState(waSessionDir(number));
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, BAILEYS_LOG) },
    logger: BAILEYS_LOG,
    printQRInTerminal: false,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  const sess = { sock, status: 'connecting', stopped: false };
  waPool.set(number, sess);
  sock.ev.on('creds.update', saveCreds);

  const isPaired = () => !!(sock.authState?.creds?.registered || sock.authState?.creds?.me);
  const notify = (html, extra = {}) => {
    if (!notifyChatId) return;
    sendRichTelegramMessage(notifyChatId, html, { parse_mode: 'HTML', ...extra }).catch(() => {});
  };

  let pairingRequested = false;
  const requestPair = async () => {
    if (pairingRequested || sess.stopped || isPaired()) return;
    pairingRequested = true;
    await richDelay(2500);
    let code = null, lastErr = null, useCustom = !!WA_PAIRING_CODE;
    for (let i = 0; i < 3 && !code && !sess.stopped; i++) {
      try {
        code = await sock.requestPairingCode(number, useCustom ? WA_PAIRING_CODE : undefined);
      } catch (e) {
        lastErr = e;
        if (useCustom && i === 0) useCustom = false; // fork gak dukung kode custom → coba kode bawaan
        await richDelay(1500);
      }
    }
    if (!code) {
      stopWA(number, true);
      notify(`❌ <b>GAGAL MINTA KODE PAIRING</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>\n⚠️ ${esc(lastErr?.message?.slice(0, 100) || 'Unknown error')}\n\nPastikan nomor benar lalu coba /addwa lagi.`);
      return;
    }
    const formatted = code.match(/.{1,4}/g)?.join('-') || code;
    const custom = !WA_PAIRING_CODE || code.replace(/-/g, '').toUpperCase() === WA_PAIRING_CODE;
    notify(
      `🔗 <b>KODE PAIRING WHATSAPP</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
      `📞 Nomor : <code>+${esc(number)}</code>\n🔑 Kode  : <code>${esc(formatted)}</code>\n\n` +
      `Buka WhatsApp → <b>Perangkat Tertaut</b> → <b>Tautkan Perangkat</b> → <b>Tautkan dengan nomor telepon</b>, lalu masukkan kode di atas.\n⏳ Kode berlaku ±1 menit.` +
      (custom ? '' : `\n\nℹ️ Versi Baileys ini belum mendukung kode custom, jadi memakai kode bawaan.`),
      { reply_markup: { inline_keyboard: [[btn('❌ Batalkan', `delwa_${number}`, 'danger')]] } }
    );
  };

  sock.ev.on('connection.update', async (u) => {
    if (sess.stopped) return;
    const { connection, lastDisconnect, qr } = u;

    if ((qr || connection === 'connecting') && !isPaired()) requestPair().catch(() => {});

    if (connection === 'open') {
      sess.status = 'connected';
      const num = sock.user?.id?.split(':')[0]?.split('@')[0] || number;
      notify(
        `✅ <b>SENDER WA AKTIF</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 Nomor : <code>+${esc(num)}</code>\n👤 Nama  : ${esc(sock.user?.name || '-')}\n\nSender ini sekarang dipakai semua user untuk fitur Cek Bio.`,
        { reply_markup: { inline_keyboard: [[btn('📱 Kelola Sender', 'menu_addwa', 'primary'), btn('🏠 Menu', 'menu_main', 'success')]] } }
      );
    }

    if (connection === 'close') {
      sess.status = 'disconnected';
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut || code === 401;

      // Pairing belum selesai (kode expired / gak dimasukin) → jangan reconnect terus-terusan
      if (!isPaired()) {
        stopWA(number, true);
        notify(`⌛ <b>PAIRING BERAKHIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>\nKode pairing kedaluwarsa atau koneksi terputus.\nUlangi dengan /addwa.`);
        return;
      }
      if (loggedOut) {
        stopWA(number, true);
        notify(`🔴 <b>SENDER WA LOGOUT</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>\nSesi dikeluarkan dari WhatsApp.\nSambungkan ulang dengan /addwa.`);
        return;
      }
      await richDelay(3000);
      if (!sess.stopped) connectWA(number, notifyChatId).catch(() => {});
    }
  });
}

// Sambungkan ulang semua sender yang tersimpan saat bot restart
async function restoreWASessions() {
  if (!fs.existsSync(WA_SESSION_DIR)) return;
  for (const d of fs.readdirSync(WA_SESSION_DIR).filter(x => /^wa_\d+$/.test(x))) {
    const number = d.replace('wa_', '');
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(WA_SESSION_DIR, d, 'creds.json'), 'utf8'));
      if (!creds?.me) continue; // belum pernah selesai pairing
      await connectWA(number, null);
      await richDelay(2000);
    } catch {}
  }
}

// ─── HELPER LOOKUP WA ────────────────────────────────────────────────
// Semua angka bisa diatur lewat env kalau perlu tuning.
const CEKBIO_CONCURRENCY = Math.max(1, Math.min(12, Number(process.env.CEKBIO_CONCURRENCY) || 6));
const CEKBIO_LOOKUP_BATCH = 40;
const CEKBIO_LOOKUP_TIMEOUT_MS = Number(process.env.CEKBIO_LOOKUP_TIMEOUT_MS) || 8000;
const CEKBIO_QUERY_TIMEOUT_MS = Number(process.env.CEKBIO_QUERY_TIMEOUT_MS) || 10000;
const CEKBIO_TICK_MS = 1000;          // interval update animasi progress
const CEKBIO_ABORT_AFTER_FAILS = 12;  // berhenti kalau sekian nomor berturut-turut gagal semua (sender macet)
const WA_NOT_FOUND_RE = /404|not[-_ ]?found|item-not-found|does not exist/i;

// Cek terdaftar/tidak. Error dibedakan dari "tidak terdaftar" supaya hasil gak menyesatkan.
// Retry sekali dengan timeout lebih panjang dulu (siapa tahu cuma lambat sesaat) sebelum nyerah.
async function waLookupBatch(sock, nums) {
  const found = new Set();
  const missing = new Set();
  const failed = new Set();
  let res = null, lastErr = null;
  const timeouts = [CEKBIO_LOOKUP_TIMEOUT_MS, CEKBIO_LOOKUP_TIMEOUT_MS * 2];
  for (let a = 0; a < timeouts.length && res === null; a++) {
    try {
      const r = await withTimeout(sock.onWhatsApp(...nums.map(n => `${n}@s.whatsapp.net`)), timeouts[a], 'lookup-timeout');
      if (r == null) throw new Error('lookup-empty'); // respons kosong ≠ "semua tidak terdaftar"
      res = r;
    } catch (e) {
      lastErr = e;
      if (a < timeouts.length - 1) await richDelay(500);
    }
  }
  if (res === null) {
    console.error('[cekbio] onWhatsApp gagal:', lastErr?.message || lastErr);
    nums.forEach(n => failed.add(n));
    return { found, missing, failed };
  }
  const wanted = new Set(nums);
  let unmatched = 0;
  for (const r of res) {
    if (!r?.exists) continue;
    const digits = String(r.jid || '').split('@')[0].split(':')[0];
    if (wanted.has(digits)) found.add(digits); else unmatched++;
  }
  // Format jid hasil gak cocok sama input (mis. LID) → cek satu-satu yang belum ketemu
  if (unmatched > 0) {
    for (const n of nums) {
      if (found.has(n)) continue;
      try {
        const one = await withTimeout(sock.onWhatsApp(`${n}@s.whatsapp.net`), CEKBIO_LOOKUP_TIMEOUT_MS, 'lookup-timeout');
        if (one?.some(x => x?.exists)) found.add(n);
      } catch { failed.add(n); }
      await richDelay(80);
    }
  }
  for (const n of nums) if (!found.has(n) && !failed.has(n)) missing.add(n);
  return { found, missing, failed };
}

// PENTING (bug lama): jangan pakai `item.id` buat nentuin exists : WA selalu ngirim balik id/jid yang
// diminta walau nomornya gak terdaftar, jadi itu SELALU truthy dan bikin nomor gak terdaftar ke-flag
// terdaftar. Sinyal yang benar: apakah field status-nya berupa string (biarpun kosong "") atau
// null/undefined. Nomor yang gak eksis gak dapat elemen <status> sama sekali dari server → null.
// Nomor yang eksis tapi belum pernah isi bio tetap dapat elemen kosong "".
async function waFetchBio(sock, num) {
  const jid = `${num}@s.whatsapp.net`;
  let r, err = null;
  for (let a = 0; a < 2; a++) {
    try { r = await withTimeout(sock.fetchStatus(jid), CEKBIO_QUERY_TIMEOUT_MS, 'status-timeout'); err = null; break; }
    catch (e) { err = e; if (a === 0) await richDelay(300); }
  }
  if (err) {
    const code = Number(err?.data ?? err?.output?.statusCode);
    return { bio: '', setAt: null, ok: false, exists: false, notFound: code === 404 || WA_NOT_FOUND_RE.test(String(err?.message || '')) };
  }
  // Baileys baru mengembalikan array [{ id, status: { status, setAt } }], versi lama object langsung
  const item = Array.isArray(r) ? r[0] : r;
  const st = item?.status;
  const rawStatus = typeof st === 'string' ? st : st?.status; // string | null | undefined
  // JANGAN di-trim: sebagian orang isi bio cuma spasi (" ") : WhatsApp tetap menganggap itu bio yang
  // "ada", jadi kalau di-trim jadi "" dia bakal salah kehitung sebagai "tanpa bio" (bug yang baru ketemu).
  const bio = rawStatus ?? '';
  const setAt = (typeof st === 'object' ? st?.setAt : item?.setAt) || null;
  return { bio, setAt, ok: true, exists: rawStatus !== null && rawStatus !== undefined };
}

// Jalankan tugas panjang di belakang layar. Telegraf baru mengambil update berikutnya setelah handler
// selesai (dan handler dibatasi 90 detik), jadi handler yang nunggu job panjang bikin bot terasa mati.
function runDetached(fn, tag = 'job') {
  Promise.resolve().then(fn).catch(e => console.error(`[${tag}]`, e?.message || e));
}
function withTimeout(promise, ms, label = 'timeout') {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label)), ms); }),
  ]).finally(() => clearTimeout(t));
}

const nodeKids = (n) => (Array.isArray(n?.content) ? n.content : []);
const nodeChild = (n, tag) => nodeKids(n).find(c => c?.tag === tag);
const nodeText = (n) => {
  const c = n?.content;
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (c instanceof Uint8Array || Buffer.isBuffer(c)) return Buffer.from(c).toString('utf8');
  return '';
};

// Label tier dari biz_identity_info.vlevel. "unknown" = Standard sudah cocok dengan hasil bot lain;
// "high" → Exclusive dan "low" → Low masih dugaan (belum ada sampel nomornya).
const BIZ_TIER_LABEL = { high: 'exclusive', unknown: 'standard', low: 'low' };

// Info akun bisnis dari respons mentah query w:biz (data yang tidak diparse Baileys).
// Agent AI = tag <automated_type> selain "unknown"/"none" (contoh nyata: "1p_partial" vs "unknown").
async function waBizInfo(sock, num) {
  const jid = `${num}@s.whatsapp.net`;
  let res = null;
  for (let a = 0; a < 2 && !res; a++) {
    try {
      res = await withTimeout(sock.query({
        tag: 'iq', attrs: { to: 's.whatsapp.net', xmlns: 'w:biz', type: 'get' },
        content: [{ tag: 'business_profile', attrs: { v: '244' }, content: [{ tag: 'profile', attrs: { jid } }] }],
      }), CEKBIO_QUERY_TIMEOUT_MS + 2000, 'biz-timeout');
    } catch { if (a === 0) await richDelay(300); }
  }
  if (!res) return { ok: false, biz: false };
  const profile = nodeChild(nodeChild(res, 'business_profile'), 'profile');
  if (!profile || !nodeKids(profile).length) return { ok: true, biz: false };
  const ident = nodeChild(profile, 'biz_identity_info')?.attrs || {};
  const vlevel = String(ident.vlevel || 'unknown').toLowerCase();
  const autoType = nodeText(nodeChild(profile, 'automated_type')).trim().toLowerCase() || 'unknown';
  const ts = Number(nodeText(nodeChild(profile, 'member_since_ts')).trim());
  return {
    ok: true, biz: true, vlevel,
    tier: BIZ_TIER_LABEL[vlevel] || 'standard',
    autoType, agentAi: !['unknown', 'none', '0'].includes(autoType),
    year: ts > 0 ? new Date(ts * 1000).getFullYear() : null,
    name: ident.display_name || '',
  };
}

// ─── DIAGNOSTIK: dump data mentah WA buat kalibrasi kolom Business Meta ───
function dumpWaNode(node) {
  if (node == null) return null;
  if (typeof node === 'string') return node;
  if (node instanceof Uint8Array || Buffer.isBuffer(node)) {
    const buf = Buffer.from(node);
    const printable = /^[\x20-\x7e\s]*$/.test(buf.toString('latin1'));
    return { _bytes: buf.length, hex: buf.subarray(0, 128).toString('hex'), ...(printable ? { text: buf.toString('utf8').slice(0, 300) } : {}) };
  }
  if (Array.isArray(node)) return node.map(dumpWaNode);
  if (typeof node === 'object' && node.tag) return { tag: node.tag, attrs: node.attrs || {}, content: dumpWaNode(node.content) };
  return node;
}

// Coba decode sertifikat verified_name (protobuf) dari node mentah, kalau ada
async function decodeVerifiedNameCerts(node) {
  const baileys = await importBaileys();
  const proto = baileys.proto;
  const found = [];
  const walk = (n) => {
    if (!n) return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.tag && (n.content instanceof Uint8Array || Buffer.isBuffer(n.content))) {
      try {
        const cert = proto.VerifiedNameCertificate.decode(Buffer.from(n.content));
        const det = proto.VerifiedNameCertificate.Details.decode(cert.details);
        const t = Number(det.issueTime?.toString?.() ?? det.issueTime ?? 0);
        found.push({
          tag: n.tag, attrs: n.attrs || {},
          serial: String(det.serial ?? ''), issuer: det.issuer, verifiedName: det.verifiedName,
          localizedNames: (det.localizedNames || []).map(x => x.name),
          issueTime: t, issueYear: t ? new Date((t > 1e12 ? t : t * 1000)).getFullYear() : null,
        });
      } catch {}
    }
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(node);
  return found;
}

// ─── CEK BIO ─────────────────────────────────────────────────────────
function runCekbioExclusive(fn) {
  cekbioPending++;
  const run = cekbioTail.then(fn, fn);
  cekbioTail = run.catch(() => {}).finally(() => { cekbioPending--; });
  return run;
}

const fmtDur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const CEKBIO_SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// Progres nyata (looked/done, step) sering diam lama nunggu 1 request lambat : kalau bar cuma ngikutin
// itu langsung, dia kelihatan macet biarpun timer jalan. Fungsi ini nyicil bar/persen di antara update
// nyata pakai rata-rata kecepatan sejauh ini, jadi keliatan real-time tiap detik, tapi dibatasi (cap)
// biar gak ngarang kejauhan ninggalin progres nyata. Nyimpen state di `st.lastRealFrac`/`st.lastRealAt`.
function smoothFrac(st, real, now = Date.now()) {
  if (st.finished) return 1;
  if (st.lastRealFrac === undefined || real > st.lastRealFrac) {
    st.lastRealFrac = real;
    st.lastRealAt = now;
  }
  const elapsed = now - st.t0;
  const dt = now - st.lastRealAt;
  const cap = st.total ? Math.min(0.15, 3 / st.total) : 0.05; // maks nyicil ~3 unit / 15% di depan data nyata
  const avgRate = st.lastRealFrac > 0 && elapsed > 0
    ? st.lastRealFrac / elapsed                // laju rata-rata asli sejauh ini
    : 0.12 / 8000;                              // belum ada progres nyata sama sekali → tebakan awal yang pelan
  return Math.min(0.99, st.lastRealFrac + Math.min(avgRate * dt, cap));
}

// Persen "asli" dihitung dari kerja yang benar-benar selesai: tahap 1 (cek terdaftar) bobot 20%,
// tahap 2 (bio + tipe akun) bobot 80% : lalu dihaluskan lewat smoothFrac biar gak kelihatan macet.
function cekbioProgressHtml(st, frame = 0) {
  const now = Date.now();
  const elapsed = now - st.t0;
  const real = st.total ? Math.min(1, (st.looked * 0.2 + st.done * 0.8) / st.total) : 0;
  const frac = smoothFrac(st, real, now);
  const pct = st.finished ? 100 : Math.min(99, Math.floor(frac * 100));
  const filled = Math.round(pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  const eta = frac > 0.03 && elapsed > 3000 ? `sisa ±${fmtDur((elapsed * (1 - frac)) / frac)}` : 'menghitung sisa waktu';
  const speed = elapsed > 2000 && st.done ? ` · ${(st.done / (elapsed / 1000)).toFixed(1)}/dtk` : '';
  return (
    `${CEKBIO_SPIN[frame % CEKBIO_SPIN.length]} <b>CEK BIO ${pct}%</b>\n` +
    `<code>${bar}</code>\n` +
    `${st.done}/${st.total} nomor · ✅ ${st.reg} · ❌ ${st.miss}${st.fail ? ` · ⚠️ ${st.fail}` : ''}\n` +
    `⏱ ${fmtDur(elapsed)} · ${eta}${speed}\n` +
    `📌 ${esc(st.phase)}`
  );
}

// Ticker generik berbasis timer, terpisah dari kerja WA: waktu & spinner (dan sekarang bar/persen)
// tetap jalan walau ada request yang lagi nunggu, jadi user selalu lihat progres hidup. Dipakai baik
// oleh cek bio maupun /cekraw lewat fungsi render yang beda. Pakai draft rich message; kalau transport
// draft mati, otomatis pindah ke 1 pesan biasa yang di-edit (dihapus saat selesai).
function startProgressTicker(chatId, st, render) {
  const draftId = richDraftId();
  let stopped = false, frame = 0, draftFails = 0, useFallback = false, fbMsgId = null;
  let current = Promise.resolve();
  const sendFrame = async (html, n) => {
    try {
      if (!useFallback) {
        const ok = await sendFixProgressDraft(chatId, draftId, html);
        draftFails = ok ? 0 : draftFails + 1;
        if (draftFails >= 2) useFallback = true;
      }
      if (useFallback && n % 2 === 0) { // edit pesan biasa dibatasi ±1/dtk per chat → tiap 2 detik
        if (fbMsgId == null) fbMsgId = (await rawTelegramSendMessage(chatId, html, { parse_mode: 'HTML' }))?.message_id ?? null;
        else await rawTelegramEditMessageText(chatId, fbMsgId, undefined, html, { parse_mode: 'HTML' });
      }
    } catch {}
  };
  const push = () => {
    if (stopped) return;
    current = current.then(() => {
      if (stopped) return;
      const n = frame++;
      return sendFrame(render(st, n), n);
    });
  };
  push();
  const timer = setInterval(push, CEKBIO_TICK_MS);
  return {
    // Panggil pas kerjaan sudah kelar (st.finished/pct/text sudah diisi state akhir), SEBELUM stop()  
    // maksa satu render terakhir kekirim biar state akhir (100%/gagal) sempat kelihatan, bukan cuma
    // ketinggalan di antara 2 tick timer. n=0 dipaksa biar lolos throttle fallback juga.
    async finish() {
      if (stopped) return;
      clearInterval(timer);
      const html = render(st, frame++);
      current = current.then(() => sendFrame(html, 0));
      try { await current; } catch {}
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      try { await current; } catch {}
      if (fbMsgId != null) { try { await rawTelegramDeleteMessage(chatId, fbMsgId); } catch {} }
    },
  };
}
const startCekbioTicker = (chatId, st) => startProgressTicker(chatId, st, cekbioProgressHtml);

// Progres /cekraw: 6 langkah tetap (tanpa bobot looked/done), jadi tinggal step/total + smoothing yang sama.
const CEKRAW_STEPS = [
  ['onWhatsApp', 'Cek status terdaftar (onWhatsApp)'],
  ['fetchStatus', 'Ambil bio (fetchStatus)'],
  ['parsed_biz_info', 'Cek tipe akun bisnis'],
  ['getBusinessProfile', 'Ambil profil bisnis (Baileys)'],
  ['raw_business_profile', 'Ambil profil bisnis (raw)'],
  ['raw_verified_name', 'Cek nama terverifikasi'],
];
function cekrawProgressHtml(st, frame = 0) {
  const now = Date.now();
  const elapsed = now - st.t0;
  const real = st.total ? Math.min(1, st.step / st.total) : 0;
  const frac = smoothFrac(st, real, now);
  const pct = st.finished ? 100 : Math.min(99, Math.floor(frac * 100));
  const filled = Math.round(pct / 5);
  const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
  return (
    `${CEKBIO_SPIN[frame % CEKBIO_SPIN.length]} <b>CEK RAW ${pct}%</b>\n` +
    `<code>${bar}</code>\n` +
    `Langkah ${st.step}/${st.total} · ⏱ ${fmtDur(elapsed)}\n` +
    `📌 ${esc(st.label)}`
  );
}

async function runCekbioJob(chatId, numbers, meta = {}) {
  const sock0 = getWaSock();
  if (!sock0) throw new Error('Sender WA sedang offline');

  const total = numbers.length;
  const registered = new Set(), missing = new Set(), failed = new Set();
  const st = { total, t0: Date.now(), looked: 0, done: 0, reg: 0, miss: 0, fail: 0, phase: 'Cek nomor terdaftar', finished: false };
  const live = cekbioLiveJobs.get(String(meta.uid));
  const sync = () => {
    st.reg = registered.size; st.miss = missing.size; st.fail = failed.size;
    if (live) {
      live.done = st.done; live.reg = st.reg; live.miss = st.miss; live.fail = st.fail;
      live.phase = st.phase; live.current = null;
    }
  };
  const ticker = startCekbioTicker(chatId, st);

  const verdict = new Map(); // num → 'yes' | 'no' | 'unknown'
  const info = new Map();    // num → { bio, setAt, ok, bz }
  const fallback = new Set(); // nomor yang verdictnya BUKAN dari onWhatsApp langsung : akurasi lebih rendah
  let lookupMode = 'onWhatsApp';
  let aborted = false;

  try {
    // ── Tahap 1: terdaftar / tidak (batch). Kalau onWhatsApp macet, sekali gagal langsung pindah ke
    //    metode cadangan (status + profil bisnis per nomor) : gak nunggu timeout berkali-kali.
    let lookupOk = true;
    for (let i = 0; i < total; i += CEKBIO_LOOKUP_BATCH) {
      const batch = numbers.slice(i, i + CEKBIO_LOOKUP_BATCH);
      if (lookupOk) {
        const r = await waLookupBatch(getWaSock() || sock0, batch);
        if (r.failed.size === batch.length) {
          lookupOk = false;
          lookupMode = 'cadangan: status + profil bisnis (onWhatsApp tidak merespon)';
          batch.forEach(n => verdict.set(n, 'unknown'));
        } else {
          for (const n of batch) {
            if (r.found.has(n)) { verdict.set(n, 'yes'); registered.add(n); }
            else if (r.failed.has(n)) verdict.set(n, 'unknown');
            else { verdict.set(n, 'no'); missing.add(n); st.done++; }
          }
        }
      } else {
        batch.forEach(n => verdict.set(n, 'unknown'));
      }
      st.looked += batch.length;
      sync();
    }

    // ── Tahap 2: bio + tipe akun, paralel per nomor (yang tidak terdaftar dilewati)
    st.phase = lookupOk ? 'Ambil bio & tipe akun' : 'Ambil bio & tipe akun (mode cadangan)';
    const queue = numbers.filter(n => verdict.get(n) !== 'no');
    let qi = 0, streak = 0;
    const worker = async () => {
      while (!aborted) {
        const num = queue[qi++];
        if (num === undefined) break;
        if (live) live.current = num;
        const sock = getWaSock() || sock0;
        const [b, z] = await Promise.all([waFetchBio(sock, num), waBizInfo(sock, num)]);
        streak = (!b.ok && !z.ok) ? streak + 1 : 0;
        if (streak >= CEKBIO_ABORT_AFTER_FAILS && !aborted) { aborted = true; st.phase = 'Sender tidak merespon, dihentikan'; }

        if (verdict.get(num) === 'yes') {
          info.set(num, { ...b, bz: z });
        } else if ((b.ok && b.exists) || z.biz) {          // mode cadangan: ada bukti akun ada
          registered.add(num); info.set(num, { ...b, bz: z }); fallback.add(num);
        } else if (b.notFound || (b.ok && !b.exists && z.ok)) {
          missing.add(num); fallback.add(num);
        } else {
          failed.add(num);
        }
        st.done++; sync();
        await richDelay(40);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CEKBIO_CONCURRENCY, queue.length) }, worker));

    // Nomor yang gak sempat diproses (job dihentikan) → jujur ditandai, bukan dianggap kosong
    for (const n of queue) {
      if (info.has(n) || missing.has(n) || failed.has(n)) continue;
      if (registered.has(n)) info.set(n, { bio: '', setAt: null, ok: false, bz: { ok: false, biz: false } });
      else failed.add(n);
    }
    sync();
    st.finished = true;
    if (live) {
      live.active = false;
      live.phase = aborted ? 'Dihentikan' : 'Selesai';
      live.current = null;
      live.finishedAt = Date.now();
    }
  } finally {
    await ticker.stop();
  }

  // ── Rekap ──
  const dur = Date.now() - st.t0;
  let hasBio = 0, noBio = 0, bioUnread = 0, biz = 0, bizUnread = 0, agentAi = 0;
  const tiers = { exclusive: 0, standard: 0, low: 0 };
  const years = {};
  for (const v of info.values()) {
    if (!v.ok) bioUnread++; else if (v.bio) hasBio++; else noBio++;
    if (v.bz && !v.bz.ok) bizUnread++;
    if (v.bz?.biz) {
      biz++;
      tiers[v.bz.tier] = (tiers[v.bz.tier] || 0) + 1;
      if (v.bz.agentAi) agentAi++;
      if (v.bz.year) years[v.bz.year] = (years[v.bz.year] || 0) + 1;
    }
  }
  const regList = numbers.filter(n => registered.has(n));
  const reg = regList.length, notRegCount = missing.size;
  const pctOf = (n) => total ? `${((n / total) * 100).toFixed(1)}%` : '0.0%';
  const speedTxt = dur > 0 ? `${(total / (dur / 1000)).toFixed(1)}/dtk` : '-';

  const fmtDate = (d) => {
    try {
      const x = new Date(d);
      if (isNaN(x) || x.getFullYear() < 2005) return null; // setAt kosong dari WA = epoch 1970
      return x.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    } catch { return null; }
  };
  const detail = numbers.map(n => {
    if (failed.has(n)) return `+${n} | ⚠️ Gagal dicek (WhatsApp tidak merespon)`;
    const tag = fallback.has(n) ? ' (fallback, belum dikonfirmasi onWhatsApp)' : '';
    if (missing.has(n)) return `+${n} | ❌ Tidak Terdaftar${tag}`;
    const v = info.get(n) || {};
    const z = v.bz || {};
    const akun = z.biz
      ? `Akun Bisnis (${z.tier})${z.name ? ` "${z.name}"` : ''}${z.agentAi ? ` + Agent AI [${z.autoType}]` : ''}${z.year ? ` | Bisnis sejak: ${z.year}` : ''}`
      : (z.ok === false ? 'Tipe akun tidak terbaca' : 'Akun Pribadi');
    const when = v.ok && v.setAt ? fmtDate(v.setAt) : null;
    // Bio yang cuma whitespace tampil kosong di teks biasa, jadi dikasih label biar jelas itu memang isinya spasi, bukan bug.
    const bioTxt = v.bio && v.bio.trim() ? v.bio : (v.bio ? '(hanya spasi/whitespace)' : (v.ok === false ? '(tidak terbaca)' : '(kosong)'));
    return `+${n} | ✅ Terdaftar${tag} | Bio: ${bioTxt} | ${akun}${when ? ` | Bio diubah: ${when}` : ''}`;
  });
  const yearLines = Object.entries(years).sort(([x], [y]) => Number(x) - Number(y)).map(([y, c]) => `- ${y}: ${c}`).join('\n');
  const fallbackWarn = fallback.size
    ? `\n⚠️ CATATAN: onWhatsApp tidak merespon untuk ${fallback.size} nomor. Status terdaftar/tidaknya nomor itu\n` +
      `dideteksi lewat metode cadangan (respons status/profil), yang lebih akurat dari sebelumnya tapi\n` +
      `tetap kurang pasti dibanding onWhatsApp langsung : nomor bertanda "(fallback)" di bawah sebaiknya\n` +
      `dicek ulang nanti atau lewat /cekraw. Kalau ini sering terjadi, kemungkinan onWhatsApp/usync sedang\n` +
      `bermasalah di sender : cek koneksi sender atau versi Baileys.\n`
    : '';
  const fileText =
    `HASIL CEK BIO : ${nowId()}\n${'='.repeat(50)}\n` +
    `Total: ${total} | Terdaftar: ${reg} | Tidak: ${notRegCount} | Gagal: ${failed.size}\n` +
    `Memiliki bio: ${hasBio} | Tanpa bio: ${noBio}${bioUnread ? ` | Bio tidak terbaca: ${bioUnread}` : ''}\n` +
    `Business Meta: ${biz} (Exclusive ${tiers.exclusive} | Standard ${tiers.standard} | Low ${tiers.low} | Agent AI ${agentAi})\n` +
    (yearLines ? `Tahun bisnis bergabung:\n${yearLines}\n` : '') +
    `Durasi: ${fmtDur(dur)} (${speedTxt}) | Metode cek terdaftar: ${lookupMode}\n` +
    `Catatan: "Tanpa bio" juga mencakup bio yang disembunyikan lewat privasi pemilik akun.${fallbackWarn}\n${'='.repeat(50)}\n\n` +
    `NOMOR TERDAFTAR\n${regList.map(n => `+${n}${fallback.has(n) ? ' (fallback)' : ''}`).join('\n') || '(kosong)'}\n\n${'='.repeat(50)}\nDETAIL\n${'='.repeat(50)}\n${detail.join('\n')}\n`;

  // Tabel ringkas: baris yang nilainya 0 dan tidak penting disembunyikan
  const row = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;
  const tierRows = Object.entries(tiers).filter(([, c]) => c > 0)
    .map(([k, c]) => row(`&nbsp;&nbsp;├ ${k[0].toUpperCase()}${k.slice(1)}`, c)).join('');
  const html =
    `✅ <b>HASIL CEK BIO SELESAI</b>` +
    (fallback.size ? `\n⚠️ ${fallback.size} nomor dicek via mode cadangan (onWhatsApp tidak merespon) : lihat file detail` : '') +
    `<table border="1"><tr><th>Statistik</th><th>Jumlah</th></tr>` +
    row('📁 Total nomor', total) +
    row('✅ Terdaftar WA', `${reg} (${pctOf(reg)})`) +
    row('❌ Tidak terdaftar', `${notRegCount} (${pctOf(notRegCount)})`) +
    (failed.size ? row('⚠️ Gagal dicek', failed.size) : '') +
    row('📝 Memiliki bio', hasBio) +
    row('📭 Tanpa bio', noBio) +
    (bioUnread ? row('🔒 Bio tidak terbaca', bioUnread) : '') +
    row('🏢 Business Meta', biz) +
    tierRows +
    (agentAi ? row('&nbsp;&nbsp;└ Agent AI', agentAi) : '') +
    Object.entries(years).sort(([x], [y]) => Number(x) - Number(y)).map(([y, c]) => row(`📅 Bisnis sejak ${y}`, c)).join('') +
    (bizUnread ? row('⚠️ Tipe akun tidak terbaca', bizUnread) : '') +
    row('⏱ Durasi', `${fmtDur(dur)} (${speedTxt})`) +
    row('📎 Detail lengkap', 'File terlampir') +
    `</table>`;

  try {
    await bot.telegram.sendDocument(chatId,
      { source: Buffer.from(fileText, 'utf8'), filename: `cekbio_${total}_nomor.txt` },
      { caption: `📎 Detail cek bio : ${total} nomor` }
    );
  } catch (e) { console.error('[cekbio] kirim file:', e?.message); }

  await sendRichTelegramMessage(chatId, html, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [
      [btn('🔄 CEK LAGI', 'cekbio_start', 'success'), btn('🏠 MENU UTAMA', 'menu_main', 'danger')],
    ]},
  });

  if (meta.uid) {
    await notifyChannel(notifCekbio(meta.uid, meta.username, {
      total, reg, notReg: notRegCount, failed: failed.size, fallback: fallback.size, durTxt: fmtDur(dur),
    }));
  }
}

async function processCekBio(ctx, uid, chatId, rawText) {
  const key = String(uid);
  if (isFeatureMaintenance('cekbio') && !isOwner(uid)) return ctx.reply(featureMaintenanceReply('cekbio'), { parse_mode: 'HTML' });
  if (!getWaSock()) {
    return ctx.reply(
      `⚠️ <b>SENDER WA BELUM TERSEDIA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nBelum ada sender WhatsApp yang aktif.\nHubungi owner untuk menyambungkan sender.`,
      { parse_mode: 'HTML' }
    );
  }
  const numbers = [...new Set(
    String(rawText).split(/[\n\r,;]+/).map(normWaNumber).filter(n => n.length >= 8 && n.length <= 15)
  )];
  if (!numbers.length) {
    return ctx.reply(
      `❌ <b>NOMOR TIDAK VALID</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nTidak ada nomor valid.\nFormat: <code>628xxxxxxxxxx</code> (1 baris 1 nomor).`,
      { parse_mode: 'HTML' }
    );
  }
  if (numbers.length > CEKBIO_MAX_PER_REQUEST) {
    return ctx.reply(
      `❌ <b>TERLALU BANYAK NOMOR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nMaksimal ${CEKBIO_MAX_PER_REQUEST} nomor per permintaan.\nKamu mengirim ${numbers.length} nomor.`,
      { parse_mode: 'HTML' }
    );
  }
  if (cekbioBusy.has(key)) {
    return ctx.reply(`⏳ Kamu masih punya proses cek bio yang berjalan. Tunggu selesai dulu.`, { parse_mode: 'HTML' });
  }

  cekbioBusy.add(key);
  cekbioLiveJobs.set(key, {
    uid,
    chatId,
    active: true,
    total: numbers.length,
    done: 0,
    reg: 0,
    miss: 0,
    fail: 0,
    phase: 'Menyiapkan cek',
    startedAt: Date.now(),
    current: null,
    queued: cekbioPending > 0,
  });
  runDetached(async () => {
    try {
      if (cekbioPending > 0) {
        await ctx.reply(
          `⏳ <b>ANTRIAN CEK BIO</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nSender lagi dipakai user lain.\nKamu masuk antrian ke-${cekbioPending + 1}, otomatis jalan setelah giliranmu.`,
          { parse_mode: 'HTML' }
        );
      }
      await runCekbioExclusive(() => runCekbioJob(chatId, numbers, { uid, username: ctx.from?.username }));
    } catch (e) {
      console.error('[cekbio err]', e?.message || e);
      await ctx.reply(`❌ <b>CEK BIO GAGAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(e?.message?.slice(0, 120) || 'Ada error di prosesnya')}`, { parse_mode: 'HTML' }).catch(() => {});
    } finally {
      cekbioBusy.delete(key);
      const live = cekbioLiveJobs.get(key);
      if (live) {
        live.active = false;
        live.phase = live.phase || 'Selesai';
        live.finishedAt = live.finishedAt || Date.now();
        setTimeout(() => cekbioLiveJobs.delete(key), 15000);
      }
    }
  }, 'cekbio');
}

function extractCekbioRawTextFromFile(buf) {
  let text = Buffer.from(buf).toString('utf8');
  // Buang BOM kalau file disimpan dari aplikasi HP.
  text = text.replace(/^\\uFEFF/, '');
  return text;
}

function cekbioFileCaption(filename, total) {
  return `📎 File ${esc(filename)} dibaca • ${total} nomor masuk`;
}

// Deteksi apakah teks adalah nomor telepon (8 15 digit, boleh ada +/spasi/dash)
function looksLikePhone(text) {
  const clean = text.replace(/[\s\-().+]/g, '');
  return /^\d{8,15}$/.test(clean);
}

// Normalisasi nomor dari plain text (strip spasi & non-digit)
function normalizePhoneText(text) {
  let d = text.replace(/[^0-9]/g, '');
  if (d.startsWith('0')) d = '62' + d.slice(1);
  return '+' + d;
}

async function fetchReplyEmailContent(smtpUser, smtpPass, sentAfterMs) {
  let client;
  try {
    client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: smtpUser, pass: smtpPass }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    let result = { found: false, subject: '', body: '', sender: FIX_TARGET_EMAIL };
    try {
      const uids = await client.search({ from: FIX_TARGET_EMAIL, since: new Date(sentAfterMs - 60000) }, { uid: true });
      if (uids && uids.length > 0) {
        const uid = uids[uids.length - 1];
        for await (const msg of client.fetch(String(uid), { envelope: true, source: true }, { uid: true })) {
          result.subject = msg.envelope && msg.envelope.subject ? msg.envelope.subject : '';
          result.sender = (msg.envelope && msg.envelope.from && msg.envelope.from[0]) ? msg.envelope.from[0].address : FIX_TARGET_EMAIL;
          const rawSource = msg.source ? msg.source.toString('utf8') : '';
          const sep1 = rawSource.indexOf('\r\n\r\n');
          const sep2 = rawSource.indexOf('\n\n');
          const splitIdx = sep1 !== -1 ? sep1 : sep2;
          let bodyRaw = splitIdx >= 0 ? rawSource.slice(splitIdx).trim() : rawSource;
          bodyRaw = bodyRaw.split('\n').filter(function(l) { return l.trim().indexOf('--') !== 0; }).join('\n').trim();
          const b64clean = bodyRaw.replace(/[\s]/g, '');
          if (/^[A-Za-z0-9+/]+=*$/.test(b64clean) && b64clean.length > 20) {
            try { bodyRaw = Buffer.from(b64clean, 'base64').toString('utf8'); } catch (e) {}
          }
          bodyRaw = bodyRaw
            .replace(/<style[^]*?<\/style>/gi, '')
            .replace(/<script[^]*?<\/script>/gi, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/\s+/g, ' ').trim();
          result.body = bodyRaw.slice(0, 800);
          result.found = true;
          break;
        }
      }
    } finally { lock.release(); }
    await client.logout();
    return result;
  } catch (e) {
    if (client) { try { await client.logout(); } catch (e2) {} }
    return { found: false, subject: '', body: '', sender: FIX_TARGET_EMAIL };
  }
}

function startImapWatcher(smtpUser, smtpPass, userId, chatId, nomor, statusMsgId, fixCmdMsgId) {
  const key = `${smtpUser}::${userId}::${nomor}`;
  if (pendingFixReplies.has(key)) return;
  const sentAt = Date.now(); let polls = 0;
  const intervalId = setInterval(async () => {
    polls++;
    if (polls >= 24) { clearInterval(intervalId); pendingFixReplies.delete(key); return; }
    const emailResult = await fetchReplyEmailContent(smtpUser, smtpPass, sentAt);
    if (emailResult.found) {
      clearInterval(intervalId); pendingFixReplies.delete(key);
      const replyKey = `reply_${userId}_${nomor.replace(/[^0-9]/g, '')}_${Date.now()}`;
      pendingFixReplies.set(replyKey, { nomor, smtpUser, ts: Date.now(), subject: emailResult.subject, body: emailResult.body, sender: emailResult.sender });
      setTimeout(() => pendingFixReplies.delete(replyKey), 3600000);

      const status = analyzeEmailReply(emailResult.body);

      if (status === 'success') {
        const aiMsg = await generateSuccessAIMessage(nomor);
        try {
          await sendRichTelegramMessage(chatId,
            `<blockquote>📬 <b>EMAIL DIBALAS : SUKSES!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 Nomor : <code>${esc(nomor)}</code>\n📧 SMTP  : <code>${esc(smtpUser)}</code>\n✅ Status : Banding berhasil terkirim!</blockquote>`,
            { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
              [{ text: '𝐂𝐨𝐩𝐲 𝐍𝐨𝐦𝐨𝐫', copy_text: { text: nomor } }],
            ]}}
          );
          await sendRichTelegramMessage(chatId,
            `<blockquote>🤖 <b>INFO HASIL FIX</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(aiMsg)}</blockquote>`,
            {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [
                [btn('❓ BANTUAN', `ai_help_${replyKey}`, 'primary')],
                [btn('📩 Lihat Isi Balasan', `view_reply_${replyKey}`, 'primary')],
              ]}
            }
          );
          // Auto hapus status msg "FIX MERAH SELESAI" setelah email reply
          if (statusMsgId) {
            setTimeout(async () => {
              try { await bot.telegram.deleteMessage(chatId, statusMsgId); } catch {}
            }, 3000);
          }
        } catch {}
        await notifyChannel(
          '<blockquote>🚀 <b>SUCCESS BANDING!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
          '👤 User   : <a href="tg://user?id='+userId+'">'+userId+'</a>\n' +
          '📱 Nomor  : <code>'+esc(sensorPhone(nomor))+'</code>\n' +
          '✅ Status : Email banding diterima\n' +
          '⏰ Waktu  : '+nowId()+'\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>'
        );
      } else {
        const aiMsg = await generateErrorAIMessage(nomor);
        try {
          await sendRichTelegramMessage(chatId,
            `<blockquote>📬 <b>EMAIL DIBALAS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 Nomor : <code>${esc(nomor)}</code>\n📧 SMTP  : <code>${esc(smtpUser)}</code>\n⚠️ Status : Perlu cek manual</blockquote>`,
            { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
              [{ text: 'Copy Nomor', copy_text: { text: nomor } }],
            ]}}
          );
          await sendRichTelegramMessage(chatId,
            `<blockquote>🤖 <b>INFO HASIL FIX</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(aiMsg)}</blockquote>`,
            {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [
                [btn('❓ BANTUAN', `ai_help_${replyKey}`, 'primary')],
                [btn('📩 Lihat Isi Balasan', `view_reply_${replyKey}`, 'primary')],
              ]}
            }
          );
          // Auto hapus status msg juga saat error reply
          if (statusMsgId) {
            setTimeout(async () => {
              try { await bot.telegram.deleteMessage(chatId, statusMsgId); } catch {}
            }, 3000);
          }
        } catch {}
      }
    }
  }, 30000);
  pendingFixReplies.set(key, { intervalId });
}

bot.action(/^ai_help_(.+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const replyKey = ctx.match[1];
  const data = pendingFixReplies.get(replyKey);
  const nomor = data?.nomor || 'nomor kamu';
  const prompt = `Berikan panduan singkat 3-4 langkah untuk cek apakah nomor WhatsApp ${nomor} sudah aktif kembali setelah banding. Bahasa Indonesia santai.`;
  const aiMsg = await askAI(prompt);
  const fallback = `1. Buka aplikasi WhatsApp\n2. Masukkan nomor ${nomor} dan verifikasi OTP\n3. Tunggu beberapa menit, coba kirim pesan\n4. Jika masih gagal, hubungi admin`;
  await ctx.reply(
    `<blockquote>❓ <b>PANDUAN CEK NOMOR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(aiMsg || fallback)}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n<i>Info bantuan</i></blockquote>`,
    { parse_mode: 'HTML' }
  );
});

bot.action(/^view_reply_(.+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const replyKey = ctx.match[1];
  const data = pendingFixReplies.get(replyKey);
  if (!data) return ctx.answerCbQuery('❌ Data balasan sudah kadaluarsa.', { show_alert: true });
  await ctx.reply(
    `<blockquote>📩 <b>ISI BALASAN EMAIL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📧 SMTP Dipakai: <code>${esc(data.smtpUser || '-')}</code>\n📧 Dari: ${esc(data.sender)}\n📌 Subject: ${esc(data.subject)}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(data.body.slice(0, 600))}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    { parse_mode: 'HTML' }
  );
});


// ═══════════════════════════════════════════
//  ANIMASI PROGRESS /fix : draft_id tetap, checklist + persen jalan
// ═══════════════════════════════════════════
function buildFixSteps(kind = 'fix') {
  return [
    { label: 'Validasi Nomor', status: 'active' },
    { label: 'Memilih Sender', status: 'pending' },
    { label: kind === 'otp' ? 'Mengirim Riset OTP' : 'Mengirim Banding', status: 'pending' },
    { label: 'Menunggu Balasan Email', status: 'pending' },
    { label: 'Selesai', status: 'pending' },
  ];
}

function renderFixStepsHtml(steps) {
  return steps.map(s => {
    if (s.status === 'done') return `✅ ${s.label}`;
    if (s.status === 'failed') return `❌ ${s.label}`;
    if (s.status === 'active') return `<b>${s.label}</b> ...`;
    return s.label;
  }).join('\n');
}

// Sengaja teks biasa (judul tebal + body), BUKAN <h3>/<table> manual : biar
// tetap lewat normalizeRichHtml() dan otomatis jadi "rich" (judul di luar
// table) kayak semua pesan lain di bot ini.
function buildFixProgressHtml(percent, statusEmoji, statusText, nomor, steps, elapsedMs = 0, frame = 0, title = 'FIX MERAH', icon = '⚡') {
  const spin = CEKBIO_SPIN[frame % CEKBIO_SPIN.length];
  return `${spin} ${icon} <b>${title}</b>\n📱 Target: <code>${esc(nomor)}</code>\n📊 Progress: <b>${percent}%</b>\nWaktu: ${fmtDur(elapsedMs)}\n📌 Status: ${statusEmoji} ${esc(statusText)}\n\n${renderFixStepsHtml(steps)}`;
}

// Render dipakai startProgressTicker tiap detik: persen "asli" cuma di-update di titik checkpoint
// (lihat doFixNomor), tapi timer & persen yang ditampilkan tetap nyicil jalan lewat smoothFrac  
// jadi gak macet biarpun lagi nunggu 1 langkah yang makan waktu lama (mis. kirim SMTP).
function fixProgressRender(st, frame) {
  const now = Date.now();
  const elapsed = now - st.t0;
  const real = st.pct / 100;
  const frac = st.finished ? 1 : smoothFrac(st, real, now);
  const shown = st.finished ? 100 : Math.min(99, Math.round(frac * 100));
  return buildFixProgressHtml(shown, st.emoji, st.text, st.nomor, st.steps, elapsed, frame, st.title || 'FIX MERAH', st.icon || '⚡');
}

// Kirim/update draft mentah ke endpoint sendRichMessageDraft dengan draft_id
// yang DIPERTAHANKAN sama di tiap panggilan → draft yang sama ke-update
// berulang, keliatan kayak animasi checklist berjalan.
let richDraftBackoffUntil = 0;
async function sendFixProgressDraft(chatId, draftId, html) {
  if (!chatId || richDraftTransportDisabled || !RICH_MESSAGE) return false;
  // Kena flood-limit Telegram (429)? Lewati frame sampai retry_after lewat : jangan dihitung gagal,
  // supaya ticker gak pindah ke mode fallback permanen cuma gara-gara kena limit sesaat.
  if (Date.now() < richDraftBackoffUntil) return true;
  try {
    const res = await richPost('sendRichMessageDraft',
      { chat_id: chatId, draft_id: draftId, rich_message: { html: normalizeRichHtml(html) } },
      { timeout: RICH_MESSAGE_TIMEOUT_MS, retries: 0 });
    if (!res.data?.ok) {
      const desc = String(res.data?.description || '');
      if (res.data?.error_code === 429 || /too many requests/i.test(desc)) {
        const wait = Number(res.data?.parameters?.retry_after) || 3;
        richDraftBackoffUntil = Date.now() + wait * 1000;
        return true;
      }
      if (/method not found|not found|unsupported|unknown method/i.test(desc)) {
        richDraftTransportDisabled = true;
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ═══════════════════════════════════════════
//  CORE FIX EXECUTOR : dipakai /fix & confirm
// ═══════════════════════════════════════════
// Nomor yang sama dari user yang sama tidak boleh diproses dua kali bersamaan (cegah email dobel).
const fixInflight = new Set();
async function doFixNomor(ctx, uid, username, chatId, nomor, fixCmdMsgId, opts = {}) {
  const inflightKey = `${uid}:${nomor}:${opts.kind === 'otp' ? 'otp' : 'fix'}`;
  if (fixInflight.has(inflightKey)) return;
  fixInflight.add(inflightKey);
  try { return await doFixNomorImpl(ctx, uid, username, chatId, nomor, fixCmdMsgId, opts); }
  finally { fixInflight.delete(inflightKey); }
}

async function doFixNomorImpl(ctx, uid, username, chatId, nomor, fixCmdMsgId, opts = {}) {
  const kind = opts.kind === 'otp' ? 'otp' : 'fix';
  const kcfg = TPL_KINDS[kind];
  let slot = String(opts.slot || '1');
  if (!tplSlots().includes(slot)) slot = '1';
  const tpl = tplGet(kind, slot);
  const ownSmtpOnly = hasOwnSmtp(uid) && !isAdmin(uid) && !hasFreePlus(uid) &&
    !(getUserPrem(uid).fix_expires && getUserPrem(uid).fix_expires > Date.now());

  const smtps = getUsableSmtps(uid);
  if (!smtps.length) {
    await sendRichTelegramMessage(chatId,
      `<blockquote>⚠️ <b>TIDAK ADA SMTP/SENDER</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nBelum ada sender yang bisa dipakai.\n\n📌 Tambah sender via:\n<b>BAWA SENDER</b> → /addsmtp</blockquote>`,
      { parse_mode: 'HTML' }
    );
    return;
  }

  // Pesan permanen : nanti di-edit jadi hasil akhir, dan ID-nya dipakai
  // startImapWatcher buat auto-hapus setelah email balasan masuk.
  const statusMsg = await sendRichTelegramMessage(chatId,
    `<blockquote>${kcfg.icon} <b>MEMPROSES ${kcfg.title}...</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 Target: <code>${esc(nomor)}</code>\n⏳ Mohon tunggu...</blockquote>`,
    { parse_mode: 'HTML' }
  );

  // Ticker hidup: timer & persen jalan tiap detik lewat draft_id-nya sendiri, checkpoint di bawah
  // cuma nge-update target (st.pct/emoji/text) : bukan ngirim render langsung (biar gak dobel draft).
  const fixSteps = buildFixSteps(kind);
  const st = { title: kcfg.title, icon: kcfg.icon, t0: Date.now(), total: 5, pct: 15, emoji: '⏳', text: 'Validasi nomor...', nomor, steps: fixSteps, finished: false, uid, username: username || null, chatId, smtpUser: null };
  const fixLiveKey = `${uid}:${nomor}`;
  fixLiveJobs.set(fixLiveKey, st);
  const ticker = startProgressTicker(chatId, st, fixProgressRender);

  await richDelay(700);

  const startIdx = opts.smtpStartIdx != null ? (opts.smtpStartIdx % smtps.length) : Math.floor(Math.random() * smtps.length);
  const smtpQueue = Array.from({ length: smtps.length }, (_, i) => smtps[(startIdx + i) % smtps.length]);
  const digits = nomor.replace(/^\+/, '');
  const country = detectCountry(digits);

  fixSteps[0].status = 'done';
  fixSteps[1].status = 'active';
  st.pct = 30; st.emoji = '🔄'; st.text = 'Memilih sender...';
  await richDelay(500);

  let smtp = null;
  let lastError = null;
  fixSteps[1].status = 'done';
  fixSteps[2].status = 'active';
  st.pct = 50; st.emoji = '⏳'; st.text = kind === 'otp' ? 'Mengirim riset OTP...' : 'Mengirim banding...';

  for (const candidate of smtpQueue) {
    try {
      const emailBody = tplRender(tpl.body, nomor);

      const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  auth: { user: candidate.user, pass: candidate.pass },
  timeout: 10000,
  connectionTimeout: 10000,
});

      // clearTimeout wajib di sini : Promise.race gak otomatis batalin timer yang kalah, jadi kalau
      // gak di-clear, timer 15 detik ini tetap nyala di background walau sendMail-nya udah kelar duluan.
      let smtpTimeoutHandle;
      const smtpTimeout = new Promise((_, reject) => { smtpTimeoutHandle = setTimeout(() => reject(new Error('SMTP timeout')), 15000); });
      try {
        await Promise.race([
          transporter.sendMail({
            from: `"WhatsApp Support" <${candidate.user}>`,
            to: FIX_TARGET_EMAIL,
            subject: tplRender(tpl.subject, nomor),
            text: emailBody,
          }),
          smtpTimeout,
        ]);
      } finally {
        clearTimeout(smtpTimeoutHandle);
      }

      smtp = candidate;
      st.smtpUser = candidate.user;
      break;
    } catch (e) {
      lastError = e;
      console.error('❌ SMTP attempt failed:', e.message);
      continue;
    }
  }

  if (!smtp) {
    const msg = lastError?.message?.slice(0, 80) || 'Semua SMTP gagal mengirim';
    fixSteps[2].status = 'failed';
    st.pct = 50; st.emoji = '❌'; st.text = kind === 'otp' ? 'Gagal mengirim riset OTP' : 'Gagal mengirim banding'; st.finished = true;
    await ticker.stop();
    try {
      await sendRichTelegramEditMessage(statusMsg.chat.id, statusMsg.message_id, null,
        `<blockquote>❌ <b>${kind === 'otp' ? 'RISET OTP GAGAL' : 'FIX GAGAL'}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📱 <code>${esc(nomor)}</code>\n⚠️ ${esc(msg)}</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch {}
    await notifyChannel(notifFixFail(uid, username, nomor, msg));
    st.finished = true;
    fixLiveJobs.delete(fixLiveKey);
    return;
  }

  fixSteps[2].status = 'done';
  fixSteps[3].status = 'active';
  st.pct = 80; st.emoji = '⏳'; st.text = kind === 'otp' ? 'Riset OTP terkirim : menunggu balasan...' : 'Banding terkirim : menunggu balasan...';
  await richDelay(500);

  const stats = readDb(SMTP_STATS_FILE, {});
  if (!stats[smtp.user]) stats[smtp.user] = { sent: 0 };
  stats[smtp.user].sent = (stats[smtp.user].sent || 0) + 1;
  writeDb(SMTP_STATS_FILE, stats);

  deductFixCredit(uid);
  if (ownSmtpOnly) incSenderDailyCount(uid);

  fixSteps[3].status = 'done';
  fixSteps[4].status = 'done';
  st.pct = 100; st.emoji = '✅'; st.text = 'Selesai'; st.finished = true;
  await ticker.stop();

  // Hasil sukses + tombol copy nomor
  try {
    await sendRichTelegramEditMessage(statusMsg.chat.id, statusMsg.message_id, null,
      `<blockquote>${kcfg.icon} <b>${kcfg.title} SELESAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ <code>${esc(nomor)}</code> ${country.flag} : Terkirim!\n📧 SMTP : <code>${esc(smtp.user)}</code>\n🧩 MT   : <b>${esc(tpl.label)}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏳ Menunggu balasan email WhatsApp...</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
        [{ text: 'Copy Nomor', copy_text: { text: nomor } }],
      ]}}
    );
  } catch {}

  await notifyChannel(notifFix(uid, username, nomor, smtp.user));
  fixLiveJobs.delete(fixLiveKey);
  startImapWatcher(smtp.user, smtp.pass, uid, chatId, nomor, statusMsg.message_id, fixCmdMsgId);

  // Auto hapus pesan asli /fix atau plain text setelah berhasil
  if (fixCmdMsgId) {
    setTimeout(async () => {
      try { await bot.telegram.deleteMessage(chatId, fixCmdMsgId); } catch {}
    }, 2000);
  }
}
// ═══════════════════════════════════════════
//  SENDER WA (OWNER) : /addwa /delwa /listwa /statuswa
// ═══════════════════════════════════════════
async function beginPairing(ctx, rawNumber) {
  const number = normWaNumber(rawNumber);
  if (number.length < 8 || number.length > 15) {
    return ctx.reply(`❌ Nomor tidak valid.\nContoh: <code>/addwa 6281234567890</code>`, { parse_mode: 'HTML' });
  }
  if (waPool.get(number)?.status === 'connected') {
    return ctx.reply(`✅ <b>SENDER SUDAH AKTIF</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>`, { parse_mode: 'HTML' });
  }
  await ctx.reply(`📱 <b>MEMINTA KODE PAIRING</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>\n⏳ Mohon tunggu beberapa detik...`, { parse_mode: 'HTML' });
  try { await connectWA(number, ctx.chat.id); }
  catch (e) {
    console.error('[addwa]', e?.message);
    await ctx.reply(`❌ Gagal memulai koneksi WA:\n${esc(e?.message?.slice(0, 100) || 'Unknown error')}`, { parse_mode: 'HTML' });
  }
}

function waPoolText() {
  const list = [...waPool.entries()];
  const rows = list.length
    ? list.map(([n, s]) => `${s.status === 'connected' ? '🟢' : s.status === 'connecting' ? '🟡' : '🔴'} <code>+${esc(n)}</code>`).join('\n')
    : 'Belum ada sender tersambung.';
  return `📱 <b>SENDER WA (CEK BIO)</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📡 Online : ${waOnlineCount()}/${list.length}\n\n${rows}\n\nSemua user memakai sender ini untuk Cek Bio.`;
}
function waPoolKeyboard() {
  const rows = [...waPool.keys()].map(n => [btn(`🗑 Hapus +${n}`, `delwa_${n}`, 'danger')]);
  rows.unshift([btn('➕ Tambah Sender', 'addwa_prompt', 'success')]);
  rows.push([btn('« Kembali', 'menu_main', 'primary')]);
  return Markup.inlineKeyboard(rows);
}

bot.command('addwa', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner yang bisa menyambungkan sender WA.');
  const arg = ctx.message.text.replace(/^\/addwa(@\w+)?/, '').trim();
  if (!arg) {
    waAddState.add(ctx.from.id);
    return ctx.reply(`📱 <b>TAMBAH SENDER WA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKirim nomor WhatsApp yang mau dijadikan sender.\nContoh: <code>6281234567890</code>`, { parse_mode: 'HTML' });
  }
  return beginPairing(ctx, arg);
});

bot.command('delwa', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const number = normWaNumber(ctx.message.text.replace(/^\/delwa(@\w+)?/, ''));
  if (!number) return ctx.reply(`❌ Format: <code>/delwa 6281234567890</code>`, { parse_mode: 'HTML' });
  stopWA(number, true);
  await ctx.reply(`🗑 <b>SENDER DIHAPUS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>`, { parse_mode: 'HTML' });
});

bot.command('listwa', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  await ctx.reply(waPoolText(), { parse_mode: 'HTML', ...waPoolKeyboard() });
});

const cekrawBusy = new Set();
bot.command('cekraw', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const num = normWaNumber(ctx.message.text.replace(/^\/cekraw(@\w+)?/, ''));
  if (num.length < 8) return ctx.reply(`❌ Format: <code>/cekraw 6281234567890</code>`, { parse_mode: 'HTML' });
  const sock = getWaSock();
  if (!sock) return ctx.reply(CEKBIO_OFFLINE(), { parse_mode: 'HTML' });
  const uid = ctx.from.id;
  if (cekrawBusy.has(uid)) return ctx.reply('⏳ /cekraw sebelumnya masih diproses, tunggu sebentar.');
  cekrawBusy.add(uid);
  const chatId = ctx.chat.id;

  runDetached(async () => {
    const st = { total: CEKRAW_STEPS.length, t0: Date.now(), step: 0, label: 'Menyiapkan...', finished: false };
    const ticker = startProgressTicker(chatId, st, cekrawProgressHtml);
    try {
      const jid = `${num}@s.whatsapp.net`;
      const out = { number: num, at: nowId() };
      const run = async (name, label, fn) => {
        st.label = label;
        try { out[name] = await withTimeout(fn(), 20000, 'timeout'); } catch (e) { out[name] = { error: e?.message || String(e) }; }
        st.step++;
      };
      const bizIq = (child) => ({ tag: 'iq', attrs: { to: 's.whatsapp.net', xmlns: 'w:biz', type: 'get' }, content: [child] });

      await run('onWhatsApp', CEKRAW_STEPS[0][1], () => sock.onWhatsApp(jid));
      await run('fetchStatus', CEKRAW_STEPS[1][1], () => sock.fetchStatus(jid));
      await run('parsed_biz_info', CEKRAW_STEPS[2][1], () => waBizInfo(sock, num));
      await run('getBusinessProfile', CEKRAW_STEPS[3][1], () => sock.getBusinessProfile(jid));
      let bizNode = null;
      await run('raw_business_profile', CEKRAW_STEPS[4][1], async () => {
        bizNode = await sock.query(bizIq({ tag: 'business_profile', attrs: { v: '244' }, content: [{ tag: 'profile', attrs: { jid } }] }));
        return dumpWaNode(bizNode);
      });
      await run('raw_verified_name', CEKRAW_STEPS[5][1], async () => {
        const node = await sock.query(bizIq({ tag: 'verified_name', attrs: { jid } }));
        return { node: dumpWaNode(node), decoded: await decodeVerifiedNameCerts(node) };
      });
      st.finished = true;

      const json = JSON.stringify(out, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2);
      await bot.telegram.sendDocument(chatId,
        { source: Buffer.from(json, 'utf8'), filename: `cekraw_${num}.json` },
        { caption: `🧪 Data mentah WA untuk +${num}` }
      );
    } finally {
      await ticker.stop();
      setTimeout(() => cekrawBusy.delete(uid), 8000); // cooldown 8 detik biar gak kena rate-limit WA
    }
  }, 'cekraw');
});

bot.command('statuswa', async (ctx) => {
  const on = waOnlineCount();
  await ctx.reply(
    `📡 <b>STATUS SENDER WA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📶 Status : ${on > 0 ? '🟢 ONLINE' : '🔴 OFFLINE'}\n📱 Sender aktif : ${on}\n⏳ Antrian : ${cekbioPending}`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('📊 CEK BIO', 'menu_cekbio', 'success')]] } }
  );
});

bot.action('menu_addwa', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  await editMenu(ctx, waPoolText(), waPoolKeyboard());
});

bot.action('addwa_prompt', async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  waAddState.add(ctx.from.id);
  await ctx.reply(`📱 <b>TAMBAH SENDER WA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKirim nomor WhatsApp yang mau dijadikan sender.\nContoh: <code>6281234567890</code>`, { parse_mode: 'HTML' });
});

bot.action(/^delwa_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  if (!isOwner(ctx.from.id)) return;
  const number = ctx.match[1];
  stopWA(number, true);
  try { await ctx.deleteMessage(); } catch {}
  await ctx.reply(`🗑 <b>SENDER DIHAPUS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor : <code>+${esc(number)}</code>`, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  CEK BIO : MENU & COMMAND (semua user, pakai sender owner)
// ═══════════════════════════════════════════
const CEKBIO_PROMPT = () =>
  `<blockquote>📊 <b>CEK BIO</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
  `Kirim nomor yang mau dicek. Bisa langsung ketik atau kirim file <b>.txt</b>.\n\n` +
  `• 1 baris = 1 nomor\n` +
  `• Bisa juga dipisah koma / titik koma\n` +
  `• Maksimal ${CEKBIO_MAX_PER_REQUEST.toLocaleString('id-ID')} nomor\n\n` +
  `Contoh:\n<code>6283123456266\n6289987654321</code>\n\n` +
  `📎 Untuk file: kirim <b>.txt</b> di chat ini, gak perlu paste isinya.</blockquote>`;

const CEKBIO_OFFLINE = () =>
  `<blockquote>📊 <b>CEK BIO</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⚠️ Sender WhatsApp lagi offline.\nCoba lagi setelah sender nyambung.</blockquote>`;

bot.action('menu_cekbio', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  if (isFeatureMaintenance('cekbio') && !isOwner(uid)) return ctx.reply(featureMaintenanceReply('cekbio'), { parse_mode: 'HTML' });
  if (!getWaSock()) {
    return editRichFeature(ctx, CEKBIO_OFFLINE(), Markup.inlineKeyboard([[btn('📡 STATUS SENDER', 'cekbio_monitor', 'primary')], [btn('« Kembali', 'menu_main', 'danger')]]), 'Memuat Cek Bio');
  }
  if (cekbioBusy.has(String(uid))) {
    return ctx.answerCbQuery('⏳ Proses cek bio kamu masih berjalan.', { show_alert: true });
  }
  cekbioState.set(String(uid), { chatId: ctx.chat.id });
  return editRichFeature(
    ctx,
    CEKBIO_PROMPT(),
    Markup.inlineKeyboard([
      [btn('📡 STATUS SENDER', 'cekbio_monitor', 'primary')],
      [btn('❌ BATAL', 'cekbio_cancel', 'danger')],
    ]),
    'Memuat Cek Bio'
  );
});

bot.action('cekbio_start', async (ctx) => {
  await safeAnswer(ctx);
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  if (isFeatureMaintenance('cekbio') && !isOwner(uid)) return ctx.reply(featureMaintenanceReply('cekbio'), { parse_mode: 'HTML' });
  if (!getWaSock()) return ctx.answerCbQuery('⚠️ Sender WA belum aktif. Hubungi owner.', { show_alert: true });
  if (cekbioBusy.has(String(uid))) return ctx.answerCbQuery('⏳ Proses cek bio kamu masih berjalan.', { show_alert: true });
  cekbioState.set(String(uid), { chatId: ctx.chat.id });
  await ctx.reply(CEKBIO_PROMPT(), { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('❌ BATAL', 'cekbio_cancel', 'danger')]] } });
});

bot.action('cekbio_cancel', async (ctx) => {
  await safeAnswer(ctx);
  cekbioState.delete(String(ctx.from.id));
  await editMenu(ctx, `❌ <b>CEK BIO DIBATALKAN</b>`, Markup.inlineKeyboard([[btn('🏠 Menu Utama', 'menu_main', 'danger')]]));
});

bot.command('cekbio', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  const chatId = ctx.chat.id;
  if (isFeatureMaintenance('cekbio') && !isOwner(uid)) return ctx.reply(featureMaintenanceReply('cekbio'), { parse_mode: 'HTML' });
  if (!getWaSock()) return ctx.reply(CEKBIO_OFFLINE(), { parse_mode: 'HTML' });
  if (cekbioBusy.has(String(uid))) return ctx.reply(`⏳ Proses cek bio kamu masih berjalan.`, { parse_mode: 'HTML' });
  const inline = ctx.message.text.replace(/^\/cekbio(@\w+)?/, '').trim();
  if (inline) return processCekBio(ctx, uid, chatId, inline);
  cekbioState.set(String(uid), { chatId });
  await sendRichTelegramMessage(chatId, CEKBIO_PROMPT(), {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [
      [btn('📡 STATUS SENDER', 'cekbio_monitor', 'primary')],
      [btn('❌ BATAL', 'cekbio_cancel', 'danger')],
    ]},
    loadingText: 'Memuat Cek Bio',
  });
});

// ═══════════════════════════════════════════
//  /fix COMMAND
// ═══════════════════════════════════════════
bot.command('fix', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;

  if (!hasFixAccess(uid)) {
    return ctx.reply(
      `<blockquote>❌ <b>AKSES DITOLAK</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKamu belum punya akses Fix Merah.\n\n📌 <b>Cara dapat akses:</b>\n💰 Beli premium via BUY PREM\n🔗 Ajak teman → dapat kredit gratis!\n📱 Tambah sender sendiri via menu\n   <b>BAWA SENDER</b></blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
        [btn('💰 BUY PREM', 'menu_buyprem', 'success')],
      ]}}
    );
  }

  const rawArgs = ctx.message.text.replace(/^\/fix(@\w+)?/, '').trim();
  if (!rawArgs) {
    return ctx.reply(
      `<blockquote>⚡ <b>FIX MERAH</b>\n📌 Cara pakai:\n/fix 6281234567890\n\n💡 Atau kirim nomor langsung tanpa command!\n🔢 Bisa sekaligus, maksimal 3 nomor dipisah spasi/baris baru.</blockquote>`,
      { parse_mode: 'HTML' }
    );
  }

  const rawNomors = rawArgs.split(/[\s,;\n]+/).filter(Boolean);
  if (rawNomors.length > 3) {
    return ctx.reply(`❌ Maksimal 3 nomor sekaligus. Kamu mengirim ${rawNomors.length} nomor.`, { parse_mode: 'HTML' });
  }
  const nomors = [];
  for (const raw of rawNomors) {
    let d = raw.replace(/[^0-9]/g, '');
    if (d.startsWith('0')) d = '62' + d.slice(1);
    const n = '+' + d;
    if (n.length < 6) return ctx.reply(`❌ Nomor tidak valid: ${esc(raw)}`, { parse_mode: 'HTML' });
    if (!nomors.includes(n)) nomors.push(n);
  }
  if (!nomors.length) return ctx.reply('❌ Nomor tidak valid.', { parse_mode: 'HTML' });

  const ownSmtpOnly = hasOwnSmtp(uid) && !isAdmin(uid) && !hasFreePlus(uid) &&
    !(getUserPrem(uid).fix_expires && getUserPrem(uid).fix_expires > Date.now());
  if (ownSmtpOnly) {
    const dailyCount = getSenderDailyCount(uid);
    if (dailyCount + nomors.length > SENDER_DAILY_LIMIT) {
      return ctx.reply(
        `<blockquote>⚠️ <b>LIMIT HARIAN TIDAK CUKUP</b>\n📊 Kamu sudah fix <b>${dailyCount}x</b> hari ini, sisa <b>${Math.max(0, SENDER_DAILY_LIMIT - dailyCount)}x</b>.\n🔒 Limit: <b>${SENDER_DAILY_LIMIT}x/hari</b>\n\n💡 Upgrade ke <b>FREE PLUS</b> (${rupiah(FREE_PLUS_PRICE)}) untuk fix tanpa batas!</blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
          [btn(`⬆️ Upgrade FREE PLUS : ${rupiah(FREE_PLUS_PRICE)}`, 'buyprem_free_plus', 'primary')],
        ]}}
      );
    }
  }

  return sendTplPicker(ctx, uid, ctx.chat.id, nomors, 'fix', ctx.message.message_id);
});

// ═══════════════════════════════════════════
//  CONFIRM FIX : tombol dari deteksi nomor otomatis
// ═══════════════════════════════════════════
bot.action('confirm_fix_yes', async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  const pending = pendingPhoneConfirm.get(uid);
  if (!pending) return ctx.answerCbQuery('⚠️ Tidak ada nomor menunggu konfirmasi.', { show_alert: true });
  pendingPhoneConfirm.delete(uid);

  if (!hasFixAccess(uid)) {
    try { await ctx.deleteMessage(); } catch {}
    return ctx.reply(
      `<blockquote>❌ <b>AKSES DITOLAK</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKamu belum punya akses Fix Merah.\n\n💰 Beli premium via BUY PREM</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('💰 BUY PREM', 'menu_buyprem', 'success')]] }}
    );
  }

  const ownSmtpOnly = hasOwnSmtp(uid) && !isAdmin(uid) && !hasFreePlus(uid) &&
    !(getUserPrem(uid).fix_expires && getUserPrem(uid).fix_expires > Date.now());
  if (ownSmtpOnly && getSenderDailyCount(uid) >= SENDER_DAILY_LIMIT) {
    try { await ctx.deleteMessage(); } catch {}
    return ctx.reply(
      `<blockquote>⚠️ <b>LIMIT HARIAN TERCAPAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🔒 Limit: <b>${SENDER_DAILY_LIMIT}x/hari</b>\n💡 Upgrade FREE PLUS untuk fix tanpa batas!</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn(`⬆️ FREE PLUS : ${rupiah(FREE_PLUS_PRICE)}`, 'buyprem_free_plus', 'primary')]] }}
    );
  }

  // Hapus pesan konfirmasi dan pesan nomor asli user
  try { await ctx.deleteMessage(); } catch {}
  try { await bot.telegram.deleteMessage(pending.chatId, pending.textMsgId); } catch {}

  return sendTplPicker(ctx, uid, pending.chatId, pending.nomor, 'fix', null);
});

bot.action('confirm_fix_no', async (ctx) => {
  await safeAnswer(ctx);
  pendingPhoneConfirm.delete(ctx.from.id);
  try { await ctx.deleteMessage(); } catch {}
});

// ═══════════════════════════════════════════
//  /mee : PANEL OWNER
// ═══════════════════════════════════════════
bot.command('mee', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const smtps = getSmtps();
  const prem = getPrem();
  const users = readDb(USERS_FILE, []);
  const bans = getBans();
  const gw = getPaymentGateway();
  const gwLabel = gwShortOf(gw);
  await ctx.reply(
    `<blockquote>👑 <b>OWNER PANEL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `🤖 Bot      : @${BOT_USERNAME}\n` +
    `📦 Version  : v${BOT_VERSION}\n` +
    `👥 Users    : ${users.length}\n` +
    `📧 SMTP     : ${smtps.length}\n` +
    `💎 Premium  : ${Object.keys(prem).length}\n` +
    `🚫 Banned   : ${Object.keys(bans).length}\n` +
    `💳 Gateway  : ${gwLabel}\n` +
    `⏰ Uptime   : ${Math.round((Date.now() - STARTED_AT) / 60000)} menit\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    { parse_mode: 'HTML', ...mainMenuKeyboard(ctx.from.id) }
  );
});

// ═══════════════════════════════════════════
//  /reflink
// ═══════════════════════════════════════════
bot.command('reflink', async (ctx) => {
  const uid = ctx.from.id;
  const stats = getRefStats(uid);
  const link = getRefLink(uid);
  await ctx.reply(
    `<blockquote>🔗 <b>LINK REFERRAL KAMU</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `<code>${esc(link)}</code>\n\n` +
    `👥 Total Undang : ${stats.inviteCount} orang\n` +
    `🎁 Kredit Earned: ${stats.totalEarned}x\n` +
    `💰 Saldo        : ${rupiah(getSaldo(uid))}\n` +
    `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `💡 Setiap teman yang join = +${REFERRAL_FIX_CREDITS}x Fix Merah gratis!\n` +
    `💸 Jika beli premium = kamu dapat bonus saldo!</blockquote>`,
    { parse_mode: 'HTML' }
  );
});

// ═══════════════════════════════════════════
//  PILIH MT : dipakai /fix dan /risetotp
// ═══════════════════════════════════════════
const tplPending = new Map();   // uid → { nomor, chatId, cmdMsgId, kind, ts }
const tplEditState = new Map(); // uid → { kind, slot, field }
const TPL_PICK_TTL_MS = 10 * 60 * 1000;

// Cek akses + limit harian (sama persis dengan yang ada di /fix). true = boleh lanjut.
async function fixBatchGate(ctx, uid, batchSize) {
  if (!hasFixAccess(uid)) {
    await ctx.reply(
      `<blockquote>❌ <b>AKSES DITOLAK</b>\nKamu belum punya akses Fix Merah.\n\n📌 <b>Cara dapat akses:</b>\n💰 Beli premium via BUY PREM\n🔗 Ajak teman : dapat fix gratis</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('💰 BUY PREM', 'menu_buyprem', 'success')]] } }
    );
    return false;
  }
  const u = getUserPrem(uid);
  const timeBased = u.fix_permanent || (u.fix_expires && u.fix_expires > Date.now());
  const ownSmtpOnly = hasOwnSmtp(uid) && !isAdmin(uid) && !hasFreePlus(uid) && !timeBased;
  if (!isAdmin(uid) && !timeBased && !ownSmtpOnly) {
    const credits = u.fix_credits || 0;
    if (credits < batchSize) {
      await ctx.reply(
        `<blockquote>❌ <b>KREDIT KURANG</b>\nButuh <b>${batchSize}</b> kredit untuk ${batchSize} nomor sekaligus, kamu punya <b>${credits}</b>.\n\n💡 Kirim lebih sedikit nomor, atau beli/ajak teman dulu.</blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('💰 BUY PREM', 'menu_buyprem', 'success')]] } }
      );
      return false;
    }
  }
  if (ownSmtpOnly) {
    const dailyCount = getSenderDailyCount(uid);
    if (dailyCount + batchSize > SENDER_DAILY_LIMIT) {
      await ctx.reply(
        `<blockquote>⚠️ <b>LIMIT HARIAN TIDAK CUKUP</b>\nSisa jatah hari ini: <b>${Math.max(0, SENDER_DAILY_LIMIT - dailyCount)}x</b>, kamu kirim ${batchSize} nomor.\n\n💡 Kirim lebih sedikit, atau upgrade FREE PLUS untuk tanpa batas.</blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn(`⬆️ Upgrade FREE PLUS : ${rupiah(FREE_PLUS_PRICE)}`, 'buyprem_free_plus', 'primary')]] } }
      );
      return false;
    }
  }
  return true;
}

async function doFixNomorBatch(ctx, uid, username, chatId, nomors, cmdMsgId, opts = {}) {
  const smtps = getUsableSmtps(uid);
  if (!smtps.length) {
    await sendRichTelegramMessage(chatId, `<blockquote>❌ <b>TIDAK ADA SENDER</b>\nBelum ada SMTP yang bisa dipakai. Tambah lewat /addsmtp.</blockquote>`, { parse_mode: 'HTML' });
    return;
  }
  if (smtps.length < nomors.length) {
    await sendRichTelegramMessage(chatId, `<blockquote>⚠️ Sender tersedia cuma ${smtps.length}, jadi sebagian nomor mungkin pakai sender yang sama.</blockquote>`, { parse_mode: 'HTML' });
  }
  const baseIdx = Math.floor(Math.random() * smtps.length);
  await Promise.allSettled(nomors.map((nomor, i) =>
    doFixNomor(ctx, uid, username, chatId, nomor, cmdMsgId, { ...opts, smtpStartIdx: baseIdx + i })
  ));
}

async function fixGate(ctx, uid) {
  if (!hasFixAccess(uid)) {
    await ctx.reply(
      `<blockquote>❌ <b>AKSES DITOLAK</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKamu belum punya akses Fix Merah.\n\n📌 <b>Cara dapat akses:</b>\n💰 Beli premium via BUY PREM\n🔗 Ajak teman → dapat kredit gratis!\n📱 Tambah sender sendiri via menu\n   <b>BAWA SENDER</b></blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('💰 BUY PREM', 'menu_buyprem', 'success')]] } }
    );
    return false;
  }
  const ownSmtpOnly = hasOwnSmtp(uid) && !isAdmin(uid) && !hasFreePlus(uid) &&
    !(getUserPrem(uid).fix_expires && getUserPrem(uid).fix_expires > Date.now());
  if (ownSmtpOnly) {
    const dailyCount = getSenderDailyCount(uid);
    if (dailyCount >= SENDER_DAILY_LIMIT) {
      await ctx.reply(
        `<blockquote>⚠️ <b>LIMIT HARIAN TERCAPAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📊 Kamu sudah kirim <b>${dailyCount}x</b> hari ini.\n🔒 Limit: <b>${SENDER_DAILY_LIMIT}x/hari</b>\n\n💡 Upgrade ke <b>FREE PLUS</b> (${rupiah(FREE_PLUS_PRICE)}) untuk tanpa batas!\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn(`⬆️ Upgrade FREE PLUS : ${rupiah(FREE_PLUS_PRICE)}`, 'buyprem_free_plus', 'primary')]] } }
      );
      return false;
    }
  }
  return true;
}

async function sendTplPicker(ctx, uid, chatId, nomorInput, kind, cmdMsgId) {
  const k = kind === 'otp' ? 'otp' : 'fix';
  if (isFeatureMaintenance('fix') && !isOwner(uid)) return sendRichTelegramMessage(chatId, featureMaintenanceReply('fix'), { parse_mode: 'HTML' });
  const kcfg = TPL_KINDS[k];
  // Terima format lama (satu nomor) dan format baru (array untuk batch).
  const nomors = (Array.isArray(nomorInput) ? nomorInput : [nomorInput])
    .map(n => String(n || '').trim())
    .filter(Boolean);
  if (!nomors.length) return sendRichTelegramMessage(chatId, '❌ Nomor tidak valid.', { parse_mode: 'HTML' });
  // Simpan keduanya agar handler baru dan pemanggil/flow lama tetap kompatibel.
  tplPending.set(uid, { nomors, nomor: nomors[0], chatId, cmdMsgId: cmdMsgId || null, kind: k, ts: Date.now() });
  const slots = tplSlots();
  const lines = slots.map(sl => esc(tplGet(k, sl).label)).join('\n');
  const rows = [];
  for (let i = 0; i < slots.length; i += 2) {
    rows.push(slots.slice(i, i + 2).map(sl => btn(tplGet(k, sl).label, `tpl_pick_${k}_${sl}`, 'primary')));
  }
  rows.push([btn('🎲 ACAK', `tpl_pick_${k}_r`, 'success'), btn('❌ Batal', 'tpl_pick_cancel', 'danger')]);
  return sendRichTelegramMessage(chatId,
    `<blockquote>${kcfg.icon} <b>PILIH MT : ${kcfg.title}</b>\n📱 Target: ${nomors.map(n => `<code>${esc(n)}</code>`).join(', ')}${nomors.length > 1 ? `\n🔢 ${nomors.length} nomor sekaligus, sender dibeda-bedain` : ''}\n\nPilih template email yang mau dikirim:\n${lines}\n<i>Tap 🎲 ACAK kalau mau bot yang pilihkan.</i></blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows }, loadingText: 'Memuat Pilihan MT' }
  );
}

bot.action(/^tpl_pick_(fix|otp)_([1-5r])$/, async (ctx) => {
  const uid = ctx.from.id;
  const kind = ctx.match[1];
  let slot = ctx.match[2];
  const pending = tplPending.get(uid);
  // Klaim pilihan SEKARANG, sebelum ada await. Kalau tombol ditekan dua kali berdekatan (atau Telegram
  // mengirim callback dua kali), tap kedua tidak menemukan pilihan lagi, jadi email tidak terkirim dobel.
  if (pending && pending.kind === kind && Date.now() - pending.ts <= TPL_PICK_TTL_MS) tplPending.delete(uid);
  await safeAnswer(ctx);
  if (isFeatureMaintenance('fix') && !isOwner(uid)) { try { await ctx.deleteMessage(); } catch {} return ctx.reply(featureMaintenanceReply('fix'), { parse_mode: 'HTML' }); }
  if (!pending || pending.kind !== kind || Date.now() - pending.ts > TPL_PICK_TTL_MS) {
    // Tap kedua (job sudah jalan) cukup diam. Hanya pilihan yang benar-benar basi yang diberi tahu.
    if (pending) {
      try { await ctx.answerCbQuery('Pilihan sudah kedaluwarsa. Kirim nomornya lagi.', { show_alert: true }); } catch {}
      try { await ctx.deleteMessage(); } catch {}
    }
    return;
  }
  const nomors = pending.nomors || [pending.nomor];
  const gateOk = nomors.length > 1 ? await fixBatchGate(ctx, uid, nomors.length) : await fixGate(ctx, uid);
  if (!gateOk) { tplPending.set(uid, pending); return; }
  try { await ctx.deleteMessage(); } catch {}
  if (slot === 'r') slot = String(1 + Math.floor(Math.random() * TPL_SLOT_COUNT));
  if (nomors.length > 1) {
    runDetached(() => doFixNomorBatch(ctx, uid, ctx.from.username, pending.chatId, nomors, pending.cmdMsgId, { kind, slot }), 'fix');
  } else {
    runDetached(() => doFixNomor(ctx, uid, ctx.from.username, pending.chatId, nomors[0], pending.cmdMsgId, { kind, slot }), 'fix');
  }
});

bot.action('tpl_pick_cancel', async (ctx) => {
  await safeAnswer(ctx);
  tplPending.delete(ctx.from.id);
  try { await ctx.deleteMessage(); } catch {}
});

// ═══════════════════════════════════════════
//  /risetotp : sama seperti /fix, tapi template untuk riset OTP
// ═══════════════════════════════════════════
bot.command('risetotp', async (ctx) => {
  if (!await requireJoined(ctx)) return;
  const uid = ctx.from.id;
  if (!await fixGate(ctx, uid)) return;

  const rawArgs = ctx.message.text.replace(/^\/risetotp(@\w+)?/, '').trim();
  if (!rawArgs) {
    return ctx.reply(
      `<blockquote>🧪 <b>RISET OTP</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📌 Cara pakai:\n/risetotp 6281234567890\n\n💡 Setelah kirim nomor, kamu bisa pilih MT yang mau dipakai.</blockquote>`,
      { parse_mode: 'HTML' }
    );
  }
  let d = rawArgs.replace(/[^0-9]/g, '');
  if (d.startsWith('0')) d = '62' + d.slice(1);
  const nomor = '+' + d;
  if (nomor.length < 6) return ctx.reply('❌ Nomor tidak valid.');
  return sendTplPicker(ctx, uid, ctx.chat.id, nomor, 'otp', ctx.message.message_id);
});

bot.action('menu_risetotp', async (ctx) => {
  await safeAnswer(ctx);
  await editMenu(ctx,
    `<blockquote>🧪 <b>RISET OTP</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Kirim permintaan tinjau soal timer/jeda verifikasi SMS ke tim WhatsApp.\n\n` +
    `📌 <b>Cara pakai:</b>\n/risetotp 6281234567890\n\n` +
    `🧩 Setelah itu pilih MT (5 pilihan) atau tap 🎲 ACAK.\n\n` +
    `📌 <b>Syarat akses:</b> sama seperti Fix Merah.</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_main', 'danger')]])
  );
});

// ═══════════════════════════════════════════
//  /editmt  /editmtotp : EDIT 5 SLOT MT (ADMIN/OWNER)
// ═══════════════════════════════════════════
function tplPanelHtml(kind) {
  const kcfg = TPL_KINDS[kind];
  const lines = tplSlots().map(sl => {
    const t = tplGet(kind, sl);
    return `<b>${esc(t.label)}</b>\n   ✉️ <i>${esc(t.subject.slice(0, 70))}</i>`;
  }).join('\n');
  return `<blockquote>✏️ <b>EDIT MT : ${kcfg.title}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${lines}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih slot yang mau diedit.\n<i>\${nomor} atau {{nomor}} otomatis diganti nomor target.</i>\n\n📌 Cara cepat:\n<code>/${kind === 'otp' ? 'editmtotp' : 'editmt'} 2 body &lt;teks&gt;</code>\n<code>/${kind === 'otp' ? 'editmtotp' : 'editmt'} 2 subject &lt;teks&gt;</code>\n<code>/${kind === 'otp' ? 'editmtotp' : 'editmt'} 2 label &lt;teks&gt;</code></blockquote>`;
}
function tplPanelKeyboard(kind) {
  const rows = [];
  const slots = tplSlots();
  for (let i = 0; i < slots.length; i += 2) {
    rows.push(slots.slice(i, i + 2).map(sl => btn(tplGet(kind, sl).label, `tpl_edit_${kind}_${sl}`, 'primary')));
  }
  rows.push([kind === 'fix' ? btn('🧪 Ke MT OTP', 'editmtotp_open', 'success') : btn('⚡ Ke MT FIX', 'editmt_open', 'success'), btn('✖ Tutup', 'tpl_panel_close', 'danger')]);
  return { inline_keyboard: rows };
}
async function openTplPanel(ctx, kind) {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  tplEditState.delete(ctx.from.id);
  return sendRichTelegramMessage(ctx.chat.id, tplPanelHtml(kind),
    { parse_mode: 'HTML', reply_markup: tplPanelKeyboard(kind), loadingText: 'Memuat Template MT' });
}

async function tplEditCommand(ctx, kind) {
  const uid = ctx.from.id;
  if (!isAdmin(uid)) return ctx.reply('❌ Hanya admin/owner.');
  const cmd = kind === 'otp' ? 'editmtotp' : 'editmt';
  const raw = String(ctx.message.text || '').replace(new RegExp('^\\/' + cmd + '(?:@\\w+)?', 'i'), '').trim();
  const m = raw.match(/^([1-5])\s+(body|subject|label)\s+([\s\S]+)$/i);
  if (!m) return openTplPanel(ctx, kind);
  try {
    const saved = tplSave(kind, m[1], m[2].toLowerCase(), m[3], uid);
    return tplSavedMessage(ctx.chat.id, kind, m[1], m[2].toLowerCase(), saved);
  } catch (e) {
    return ctx.reply(`❌ Gagal simpan: ${esc(e?.message || 'error')}`, { parse_mode: 'HTML' });
  }
}
async function tplSavedMessage(chatId, kind, slot, field, saved) {
  const kcfg = TPL_KINDS[kind];
  const fieldLabel = field === 'body' ? 'BODY' : field === 'subject' ? 'SUBJECT' : 'LABEL';
  return sendRichTelegramMessage(chatId,
    `<blockquote>✅ <b>${fieldLabel} MT ${kcfg.title} #${slot} DISIMPAN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(saved.slice(0, 2500))}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n<i>Langsung aktif, tanpa restart.</i></blockquote>`,
    { parse_mode: 'HTML', loadingText: 'Menyimpan Template MT' }
  );
}

bot.command('editmt', (ctx) => tplEditCommand(ctx, 'fix'));
bot.command('editmtotp', (ctx) => tplEditCommand(ctx, 'otp'));
bot.command('editsubject', (ctx) => openTplPanel(ctx, 'fix')); // alias lama → sekarang lewat panel MT

bot.action('editmt_open', async (ctx) => { await safeAnswer(ctx); if (!isAdmin(ctx.from.id)) return; return openTplPanel(ctx, 'fix'); });
bot.action('editmtotp_open', async (ctx) => { await safeAnswer(ctx); if (!isAdmin(ctx.from.id)) return; return openTplPanel(ctx, 'otp'); });
bot.action('editsubject_open', async (ctx) => { await safeAnswer(ctx); if (!isAdmin(ctx.from.id)) return; return openTplPanel(ctx, 'fix'); });
bot.action('tpl_panel_close', async (ctx) => { await safeAnswer(ctx); try { await ctx.deleteMessage(); } catch {} });

bot.action(/^tpl_edit_(fix|otp)_([1-5])$/, async (ctx) => {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  const kind = ctx.match[1], slot = ctx.match[2];
  const t = tplGet(kind, slot);
  return sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>✏️ <b>MT ${TPL_KINDS[kind].title} #${slot} : ${esc(t.label)}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✉️ <b>Subject:</b> ${esc(t.subject)}\n\n${esc(t.body.slice(0, 1800))}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nMau edit bagian mana?</blockquote>`,
    { parse_mode: 'HTML', loadingText: 'Memuat Template MT', reply_markup: { inline_keyboard: [
      [btn('✏️ Body', `tpl_field_${kind}_${slot}_body`, 'primary'), btn('✉️ Subject', `tpl_field_${kind}_${slot}_subject`, 'primary')],
      [btn('🏷 Label', `tpl_field_${kind}_${slot}_label`, 'primary'), btn('♻️ Reset Default', `tpl_reset_${kind}_${slot}`, 'danger')],
      [btn('« Kembali', `tpl_panel_${kind}`, 'success')],
    ] } }
  );
});

bot.action(/^tpl_panel_(fix|otp)$/, async (ctx) => {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  return openTplPanel(ctx, ctx.match[1]);
});

bot.action(/^tpl_field_(fix|otp)_([1-5])_(body|subject|label)$/, async (ctx) => {
  await safeAnswer(ctx);
  const uid = ctx.from.id;
  if (!isAdmin(uid)) return;
  const [, kind, slot, field] = ctx.match;
  tplEditState.set(uid, { kind, slot, field });
  const fieldLabel = field === 'body' ? 'body email' : field === 'subject' ? 'subject email' : 'label tombol';
  return sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>✏️ <b>EDIT ${fieldLabel.toUpperCase()} : MT ${TPL_KINDS[kind].title} #${slot}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKirim ${fieldLabel} baru di pesan berikutnya.\n<i>\${nomor} atau {{nomor}} otomatis diganti nomor target.</i>\n\nKetik <code>/cancel</code> untuk batal.</blockquote>`,
    { parse_mode: 'HTML', loadingText: 'Menyiapkan Edit MT' }
  );
});

bot.action(/^tpl_reset_(fix|otp)_([1-5])$/, async (ctx) => {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  const [, kind, slot] = ctx.match;
  tplReset(kind, slot);
  return sendRichTelegramMessage(ctx.chat.id,
    `<blockquote>♻️ <b>MT ${TPL_KINDS[kind].title} #${slot} DIKEMBALIKAN KE DEFAULT</b></blockquote>`,
    { parse_mode: 'HTML', loadingText: 'Mereset Template MT' }
  );
});

// ═══════════════════════════════════════════
//  /infc : BANTUAN COMMAND
// ═══════════════════════════════════════════
bot.command('infc', async (ctx) => {
  const isAdm = isAdmin(ctx.from.id);
  let t = `<blockquote>📖 <b>PANDUAN COMMAND</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n\n`;
  t += `<b>👤 USER:</b>\n`;
  t += `/start : Menu utama\n/fix &lt;nomor&gt; : Fix nomor WA\n/cekbio : Cek nomor terdaftar WA + bio\n/risetotp &lt;nomor&gt; : Riset OTP (pilih MT)\n/statuswa : Status sender WA\n/addsmtp &lt;email&gt;|&lt;pass&gt; : Tambah sender sendiri\n/listsmtp : Lihat sender kamu\n/delsmtp &lt;id&gt; : Hapus sender\n/reflink : Link referral\n/dashboard : Dashboard statistik\n/history : Riwayat transaksi\n/order [id] : Cari order\n/profile : Profil akun\n/redem &lt;kode&gt; : Klaim kode redeem\n\n`;
  if (isAdm) {
    t += `<b>👮 ADMIN/OWNER:</b>\n`;
    t += `/addprem &lt;id&gt; [hari|permanen] : Tambah premium\n/delprem &lt;id&gt; : Hapus premium\n/listprem : List premium\n/addadmin &lt;id&gt; : Tambah admin\n/deladmin &lt;id&gt; : Hapus admin\n/listadmin : List admin\n/addsmtp &lt;email&gt;|&lt;pass&gt; : Tambah SMTP pool\n/listsmtp : List SMTP\n/delsmtp &lt;id&gt; : Hapus SMTP\n/b &lt;id&gt; &lt;alasan&gt; : Ban user\n/unb &lt;id&gt; : Unban user\n/listban : List ban\n/addsaldo &lt;id&gt; &lt;jumlah&gt; : Tambah saldo\n/delsaldo &lt;id&gt; &lt;jumlah&gt; : Kurangi saldo\n/bc : Broadcast\n/bcpin : Broadcast + pin\n/cr &lt;kode&gt; &lt;total&gt; &lt;hadiah&gt; : Buat redeem\n/listredem : List redeem\n/delredem &lt;kode&gt; : Hapus redeem\n/uprice : Set harga paket\n/status : Statistik SMTP\n/mtc &lt;alasan&gt; : Aktifkan maintenance\n/mt : Matikan maintenance\n/setpg &lt;pakasir|sanpay|hoose|manual&gt; : Ganti payment gateway\n/mee : Panel owner\n/backup : Backup database (kirim ZIP)\n/rdb : Reset DB: hapus user blokir & grup kick\n/promo : Aktifkan promo diskon sementara\n/monitor : Monitor server realtime (1 pesan)\n/editmt <teks> : Edit body email Fix Merah\n/editsubject <teks> : Edit subject email Fix Merah\n\n`;
  }
  t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nv${BOT_VERSION} by ${BOT_CREATOR}</blockquote>`;
  ctx.reply(t, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  MAINTENANCE COMMANDS
// ═══════════════════════════════════════════
bot.command('freezevip', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const f = getVipFreeze();
  if (f.active) return ctx.reply('⚠️ Sudah dibekukan. Pakai /unfreezevip untuk cairin.', { parse_mode: 'HTML' });
  const reason = ctx.message.text.split(/\s+/).slice(1).join(' ') || 'Freeze VIP';
  writeDb(VIP_FREEZE_FILE, { active: true, reason, setAt: Date.now() });
  await ctx.reply(`<blockquote>🧊 <b>VIP DIBEKUKAN</b>\n📋 Alasan: ${esc(reason)}\nSemua fitur (fix, cekbio, dll) tetap jalan normal.\nDurasi VIP user cuma dipause selama ini aktif.\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
});

bot.command('unfreezevip', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const f = getVipFreeze();
  if (!f.active) return ctx.reply('⚠️ Belum ada freeze aktif.', { parse_mode: 'HTML' });
  const downtimeMs = Date.now() - f.setAt;
  const count = downtimeMs > 0 ? freezeFixExpiry(f.setAt, downtimeMs) : 0;
  writeDb(VIP_FREEZE_FILE, { active: false, reason: '', setAt: 0 });
  const min = Math.round(downtimeMs / 60000);
  await ctx.reply(`<blockquote>✅ <b>VIP DICAIRKAN</b>\n🧊 Durasi ${count} user dimundurkan ${min} menit (nggak kepotong selama dibekukan).\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
});

bot.command('mtc', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  const feature = FEATURE_LABELS[parts[0]] ? parts[0] : null;
  const reason = (feature ? parts.slice(1) : parts).join(' ') || 'Sedang maintenance';
  if (feature) {
    setFeatureMaintenance(feature, true, reason);
    const label = esc(FEATURE_LABELS[feature].toUpperCase());
    await ctx.reply(`<blockquote>🔧 <b>${label} MAINTENANCE AKTIF</b>\n📋 Alasan: ${esc(reason)}\nFitur lain tetap jalan normal.\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
    await notifyChannel(`<blockquote>🔧 <b>${label} MAINTENANCE</b>\n📋 ${esc(reason)}\n⏰ ${nowId()}</blockquote>`);
    return;
  }
  setMaintenance(true, reason);
  await ctx.reply(`<blockquote>🔧 <b>MAINTENANCE AKTIF</b>\n📋 Alasan: ${esc(reason)}\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
  await notifyChannel(`<blockquote>🔧 <b>BOT MAINTENANCE</b>\n📋 ${esc(reason)}\n⏰ ${nowId()}</blockquote>`);
});

bot.command('mt', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const arg = ctx.message.text.split(/\s+/)[1];
  if (FEATURE_LABELS[arg]) {
    const result = setFeatureMaintenance(arg, false);
    const label = esc(FEATURE_LABELS[arg].toUpperCase());
    await ctx.reply(`<blockquote>✅ <b>${label} SELESAI</b>\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
    await notifyChannel(`<blockquote>✅ <b>${label} ONLINE KEMBALI</b>\n⏰ ${nowId()}</blockquote>`);
    return;
  }
  setMaintenance(false);
  await ctx.reply(`<blockquote>✅ <b>MAINTENANCE SELESAI</b>\n⏰ ${nowId()}</blockquote>`, { parse_mode: 'HTML' });
  await notifyChannel(`<blockquote>✅ <b>BOT KEMBALI ONLINE</b>\n⏰ ${nowId()}</blockquote>`);
});

// ═══════════════════════════════════════════
//  /uprice : SET HARGA
// ═══════════════════════════════════════════
const upriceEditState = new Map();

function buildUpriceMenu() {
  const pricing = loadPricing();
  const rows = Object.keys(pricing).map(k => {
    const p = pricing[k];
    return [btn(`${esc(p.label)} : ${rupiah(p.amount)} / ${hoursLabel(p.hours)}`, `uprice_edit_${k}`, 'primary')];
  });
  rows.push([btn('🔄 Reset semua ke default', 'uprice_reset', 'danger')]);
  rows.push([btn('« Kembali', 'menu_main', 'danger')]);
  return Markup.inlineKeyboard(rows);
}

bot.command('uprice', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const pricing = loadPricing();
  let t = `<blockquote>💰 <b>SETTING HARGA PAKET</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  for (const k of Object.keys(pricing)) {
    const p = pricing[k];
    t += `📦 <b>${esc(p.label)}</b>\n   💰 Harga  : ${rupiah(p.amount)}\n   ⏱ Durasi : ${hoursLabel(p.hours)}\n\n`;
  }
  t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih paket untuk diubah:</blockquote>`;
  await ctx.reply(t, { parse_mode: 'HTML', ...buildUpriceMenu() });
});

bot.action(/^uprice_edit_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const key = ctx.match[1]; const p = loadPricing()[key];
  if (!p) return ctx.answerCbQuery('❌ Paket tidak ditemukan.', { show_alert: true });
  upriceEditState.set(ctx.from.id, { key, step: 'dur' });
  await editMenu(ctx,
    `<blockquote>✏️ <b>EDIT PAKET: ${esc(p.label)}</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n💰 Harga saat ini: ${rupiah(p.amount)}\n⏱ Durasi: ${hoursLabel(p.hours)}\n\nPilih durasi baru:</blockquote>`,
    Markup.inlineKeyboard([
      [btn('⏱ Tetap (tidak ubah durasi)', `uprice_dur_keep_${key}`, 'primary')],
      [btn('⏱ Custom jam', `uprice_dur_jam_${key}`, 'primary'), btn('⏱ Custom hari', `uprice_dur_hari_${key}`, 'primary')],
      [btn('« Batal', 'menu_main', 'danger')],
    ])
  );
});

bot.action(/^uprice_dur_keep_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const key = ctx.match[1]; const p = loadPricing()[key];
  upriceEditState.set(ctx.from.id, { key, step: 'price', hours: p.hours });
  await editMenu(ctx,
    `<blockquote>✏️ Ketik harga baru untuk <b>${esc(p.label)}</b> (angka saja):\nContoh: <code>5000</code></blockquote>`,
    Markup.inlineKeyboard([[btn('« Batal', 'menu_main', 'danger')]])
  );
});

bot.action(/^uprice_dur_jam_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const key = ctx.match[1];
  upriceEditState.set(ctx.from.id, { key, step: 'dur_custom_jam' });
  await editMenu(ctx,
    `<blockquote>⏱ Ketik durasi baru dalam <b>JAM</b>:\nContoh: <code>24</code> = 24 jam</blockquote>`,
    Markup.inlineKeyboard([[btn('« Batal', 'menu_main', 'danger')]])
  );
});

bot.action(/^uprice_dur_hari_(.+)$/, async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  const key = ctx.match[1];
  upriceEditState.set(ctx.from.id, { key, step: 'dur_custom_hari' });
  await editMenu(ctx,
    `<blockquote>⏱ Ketik durasi baru dalam <b>HARI</b>:\nContoh: <code>7</code> = 7 hari</blockquote>`,
    Markup.inlineKeyboard([[btn('« Batal', 'menu_main', 'danger')]])
  );
});

bot.action('uprice_reset', async (ctx) => {
  await safeAnswer(ctx); if (!isOwner(ctx.from.id)) return;
  resetPricing();
  await editMenu(ctx,
    `<blockquote>✅ <b>HARGA DIRESET</b>\nSemua harga kembali ke default.\n⏰ ${nowId()}</blockquote>`,
    Markup.inlineKeyboard([[btn('« Kembali', 'menu_main', 'danger')]])
  );
});

// ═══════════════════════════════════════════
//  /status : TOTAL PENGIRIMAN PER SMTP
// ═══════════════════════════════════════════
bot.command('status', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const smtps = getSmtps(); const stats = readDb(SMTP_STATS_FILE, {});
  let total = 0;
  let t = `<blockquote>📈 <b>STATUS SMTP</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  if (!smtps.length) { t += 'Belum ada SMTP.\n'; }
  else {
    for (const s of smtps) {
      const sent = (stats[s.user]||{}).sent || 0; total += sent;
      t += `📧 <code>${esc(sensorEmail(s.user))}</code>\n   ✉️ Terkirim: <b>${sent}x</b>\n\n`;
    }
    t += `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📊 Grand Total: <b>${total}x</b>`;
  }
  t += `</blockquote>`;
  ctx.reply(t, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  REDEEM SYSTEM
// ═══════════════════════════════════════════
function getRedeems()  { return readDb(REDEEM_FILE, {}); }
function saveRedeems(d) { writeDb(REDEEM_FILE, d); }
function parseHadiah(str) {
  const m = str.trim().match(/^(\d+)(j|d|k)$/i);
  if (!m) return null;
  const n = parseInt(m[1]); const unit = m[2].toLowerCase();
  if (unit === 'j') return { hours: n, label: `${n} Jam Fix Merah` };
  if (unit === 'd') return { hours: n * 24, label: `${n} Hari Fix Merah` };
  if (unit === 'k') return { credits: n, label: `${n} Kredit Fix Merah` };
  return null;
}
function grantRedeemReward(uid, reward) {
  if (reward.hours) {
    const cur = getUserPrem(uid);
    const base = (cur.fix_expires && cur.fix_expires > Date.now()) ? cur.fix_expires : Date.now();
    setUserPrem(uid, { fix_expires: base + reward.hours * 3600 * 1000 });
  } else if (reward.credits) {
    const cur = getUserPrem(uid);
    setUserPrem(uid, { fix_credits: (cur.fix_credits || 0) + reward.credits });
  }
}

bot.command('cr', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const parts = ctx.message.text.split(/\s+/).slice(1);
  if (parts.length < 3) return ctx.reply(
    `<blockquote>❌ Format: /cr &lt;kode&gt; &lt;total&gt; &lt;hadiah&gt;\nContoh: /cr GRATIS5 5 2j\n\n💡 Format hadiah:\n• 1j = 1 jam fix merah\n• 2d = 2 hari fix merah\n• 5k = 5 kredit fix merah</blockquote>`,
    { parse_mode: 'HTML' });
  const code = parts[0].toLowerCase(); const total = parseInt(parts[1]); const hadiah = parseHadiah(parts[2]);
  if (isNaN(total) || total <= 0) return ctx.reply('❌ Total harus angka > 0.');
  if (!hadiah) return ctx.reply('❌ Format hadiah salah.\nContoh: 1j, 2d, 5k');
  const redeems = getRedeems();
  if (redeems[code]) return ctx.reply(`❌ Kode <code>${esc(code)}</code> sudah ada.`, { parse_mode: 'HTML' });
  redeems[code] = { total, used: 0, rewardHours: hadiah.hours || null, rewardCredits: hadiah.credits || null, rewardLabel: hadiah.label, createdBy: ctx.from.id, createdAt: Date.now(), usedBy: [] };
  saveRedeems(redeems);
  await ctx.reply(
    `<blockquote>✅ <b>KODE REDEEM DIBUAT</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🎫 Kode   : <code>${esc(code)}</code>\n👥 Kuota  : ${total}x\n🎁 Hadiah : ${esc(hadiah.label)}\n👮 Oleh   : ${ctx.from.id}\n⏰ Waktu  : ${nowId()}\n\n📤 Menyebarkan ke semua user...</blockquote>`,
    { parse_mode: 'HTML' });
  await notifyChannel(
    '<blockquote>🎫 <b>KODE REDEEM BARU!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '🎫 Kode   : <code>'+esc(code)+'</code>\n' +
    '🎁 Hadiah : <b>'+esc(hadiah.label)+'</b>\n' +
    '👥 Kuota  : '+total+'x\n' +
    '⏰ Waktu  : '+nowId()+'\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n' +
    '✅ Gunakan: /redem '+esc(code)+'</blockquote>'
  );
  const users = readDb(USERS_FILE, []);
  ;(async () => {
    for (const u of users) {
      if (isBroadcastBlockedUser(u)) continue;
      try {
        await sendRichTelegramMessage(u.id,
          `<blockquote>🎉 <b>ADA KODE REDEEM GRATIS!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🎫 Kode   : <code>${esc(code)}</code>\n🎁 Hadiah : <b>${esc(hadiah.label)}</b>\n👥 Kuota  : ${total}x (siapa cepat dia dapat!)\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Cara klaim:\n/redem <code>${esc(code)}</code></blockquote>`,
          { parse_mode: 'HTML' });
      } catch {}
      await new Promise(r => setTimeout(r, 50));
    }
  })();
});

bot.command('redem', async (ctx) => {
  const code = ctx.message.text.split(/\s+/)[1]?.toLowerCase();
  if (!code) return ctx.reply(`<blockquote>❌ Format: /redem &lt;kode&gt;\nContoh: /redem gratis5</blockquote>`, { parse_mode: 'HTML' });
  const redeems = getRedeems(); const rd = redeems[code];
  if (!rd) return ctx.reply(`<blockquote>❌ Kode tidak ditemukan.\nPastikan kode benar!</blockquote>`, { parse_mode: 'HTML' });
  if (rd.used >= rd.total) return ctx.reply(`<blockquote>❌ Kuota kode sudah habis! (${rd.used}/${rd.total})</blockquote>`, { parse_mode: 'HTML' });
  const uid = String(ctx.from.id);
  if (rd.usedBy.includes(uid)) return ctx.reply(`<blockquote>❌ Kamu sudah pernah klaim kode ini!</blockquote>`, { parse_mode: 'HTML' });
  rd.used++; rd.usedBy.push(uid); redeems[code] = rd; saveRedeems(redeems);
  grantRedeemReward(ctx.from.id, { hours: rd.rewardHours, credits: rd.rewardCredits });
  const sisa = rd.total - rd.used;
  await ctx.reply(
    `<blockquote>🎉 <b>KLAIM BERHASIL!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🎫 Kode    : <code>${esc(code)}</code>\n🎁 Hadiah  : <b>${esc(rd.rewardLabel)}</b>\n📦 Sisa    : ${sisa}x tersisa\n⏰ Waktu   : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n✅ Akses Fix Merah aktif! Ketik /fix untuk mulai.</blockquote>`,
    { parse_mode: 'HTML' });
  await notifyChannel(
    `<blockquote>🎉 <b>KODE DIKLAIM!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n👤 User   : <a href="tg://user?id=${ctx.from.id}">${ctx.from.id}</a>${ctx.from.username ? ' @'+esc(ctx.from.username) : ''}\n🎫 Kode   : <code>${esc(code)}</code>\n🎁 Hadiah : <b>${esc(rd.rewardLabel)}</b>\n📦 Sisa   : ${sisa}x dari ${rd.total}x\n⏰ Waktu  : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`
  );
});

bot.command('listredem', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const redeems = getRedeems(); const keys = Object.keys(redeems);
  if (!keys.length) return ctx.reply('📋 Belum ada kode redeem.');
  let t = `<blockquote>🎫 <b>DAFTAR KODE REDEEM (${keys.length})</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n`;
  keys.slice(0,15).forEach(k => {
    const r = redeems[k];
    const status = r.used >= r.total ? '❌ Habis' : '✅ Aktif';
    t += `🎫 <code>${esc(k)}</code>\n   🎁 ${esc(r.rewardLabel)} | ${r.used}/${r.total} klaim | ${status}\n\n`;
  });
  if (keys.length > 15) t += `...dan ${keys.length-15} lainnya\n`;
  t += `</blockquote>`;
  ctx.reply(t, { parse_mode: 'HTML' });
});

bot.command('delredem', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const code = ctx.message.text.split(/\s+/)[1]?.toLowerCase();
  if (!code) return ctx.reply('❌ /delredem <kode>');
  const redeems = getRedeems();
  if (!redeems[code]) return ctx.reply(`❌ Kode tidak ditemukan.`);
  delete redeems[code]; saveRedeems(redeems);
  ctx.reply(`✅ Kode <code>${esc(code)}</code> dihapus.`, { parse_mode: 'HTML' });
});

// ═══════════════════════════════════════════
//  BOT CHATS TRACKING (untuk channel broadcast)
// ═══════════════════════════════════════════
function getBotChats() { return readDb(BOT_CHATS_FILE, {}); }
function addBotChat(chatId, title, type) {
  const c = getBotChats();
  c[String(chatId)] = { chatId, title: title || String(chatId), type, addedAt: Date.now() };
  writeDb(BOT_CHATS_FILE, c);
}
function removeBotChat(chatId) {
  const c = getBotChats(); delete c[String(chatId)]; writeDb(BOT_CHATS_FILE, c);
}

bot.on('my_chat_member', async (ctx) => {
  try {
    const chat = ctx.chat;
    const ns = ctx.myChatMember?.new_chat_member?.status;
    if (['member','administrator'].includes(ns) && ['group','supergroup','channel'].includes(chat?.type)) {
      addBotChat(chat.id, chat.title, chat.type);
    } else if (['left','kicked'].includes(ns)) {
      removeBotChat(chat.id);
    }
  } catch {}
});

// ═══════════════════════════════════════════
//  BROADCAST
// ═══════════════════════════════════════════

const bcPendingState = new Map();
// state: { text, entities, replyChatId, replyMsgId, doPin, toUser, toChannel, selMsgId, chatCtxId }

function bcSelectionKeyboard(adminId, toUser, toChannel) {
  return { reply_markup: { inline_keyboard: [
    [
      btn(`${toUser ? '☑️' : '☐'} TO USER`, `bc_tu_${adminId}`, 'primary'),
      btn(`${toChannel ? '☑️' : '☐'} TO CHANNEL`, `bc_tc_${adminId}`, 'primary'),
    ],
    [btn('🚀 GAS KIRIM', `bc_go_${adminId}`, 'success')],
  ]}};
}

async function runBroadcastToUsers(users, adminChatId, statusMsgId, replyChatId, replyMsgId, plainText, plainEntities, doPin) {
  let ok = 0; let fail = 0; let skipped = 0;
  for (const u of users) {
    if (isBroadcastBlockedUser(u)) { skipped++; continue; }
    try {
      let sent;
      if (replyMsgId) sent = await bot.telegram.copyMessage(u.id, replyChatId, replyMsgId);
      else sent = await sendRichTelegramMessage(u.id, plainText, { entities: plainEntities });
      if (doPin && sent?.message_id) {
        try { await bot.telegram.pinChatMessage(u.id, sent.message_id, { disable_notification: true }); } catch {}
      }
      ok++;
    } catch { fail++; }
    await new Promise(r => setTimeout(r, 30));
    if ((ok + fail + skipped) % 30 === 0) {
      try { await sendRichTelegramEditMessage(adminChatId, statusMsgId, null, '📢 ' + (ok+fail+skipped) + '/' + users.length + ' | ✅ ' + ok + ' | 🚫 ' + skipped + ' | ❌ ' + fail); } catch {}
    }
  }
  return { ok, fail, skipped, total: users.length };
}

async function runBroadcastToChannels(chats, adminChatId, statusMsgId, replyChatId, replyMsgId, plainText, plainEntities) {
  let ok = 0; let fail = 0;
  const chatList = Object.values(chats);
  for (const c of chatList) {
    try {
      if (replyMsgId) await bot.telegram.copyMessage(c.chatId, replyChatId, replyMsgId);
      else await sendRichTelegramMessage(c.chatId, plainText, { entities: plainEntities });
      ok++;
    } catch { fail++; }
    await new Promise(r => setTimeout(r, 100));
  }
  return { ok, fail, total: chatList.length };
}

function parseBcArgs(ctx, prefix) {
  const reply = ctx.message.reply_to_message;
  let plainText = null; let plainEntities = null;
  if (!reply) {
    const fullText = ctx.message.text || '';
    const ents = ctx.message.entities || [];
    const cmdEnt = ents.find(e => e.type === 'bot_command' && e.offset === 0);
    let off = cmdEnt ? cmdEnt.length : prefix.length;
    while (off < fullText.length && /\s/.test(fullText[off])) off++;
    if (off >= fullText.length) return null;
    plainText = fullText.substring(off);
    plainEntities = ents.filter(e => e.type !== 'bot_command' && e.offset >= off).map(e => Object.assign({}, e, { offset: e.offset - off }));
  }
  return { reply, plainText, plainEntities };
}

bot.command('bc', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const parsed = parseBcArgs(ctx, '/bc');
  if (!parsed) return ctx.reply('<blockquote>❌ <b>Cara /bc:</b>\n1. Reply pesan lalu ketik /bc\n2. Atau: /bc &lt;teks&gt;\n\n📌 Broadcast + pin: /bcpin</blockquote>', { parse_mode: 'HTML' });
  const adminId = ctx.from.id;
  const users = readDb(USERS_FILE, []);
  const chats = getBotChats();
  const modeLabel = parsed.reply ? '📎 Reply' : '✏️ Teks';
  const selMsg = await ctx.reply(
    `<blockquote>📢 <b>PILIH TARGET BROADCAST</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📝 Mode     : ${modeLabel}\n👥 Users    : ${users.length}\n📡 Channel/Grup: ${Object.keys(chats).length}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n<i>Centang target lalu tekan GAS KIRIM</i></blockquote>`,
    { parse_mode: 'HTML', ...bcSelectionKeyboard(adminId, true, false) }
  );
  bcPendingState.set(adminId, {
    plainText: parsed.plainText,
    entities: parsed.plainEntities,
    replyChatId: parsed.reply ? ctx.chat.id : null,
    replyMsgId: parsed.reply ? parsed.reply.message_id : null,
    doPin: false,
    toUser: true,
    toChannel: false,
    selMsgId: selMsg.message_id,
    chatCtxId: ctx.chat.id,
  });
  setTimeout(() => bcPendingState.delete(adminId), 300000);
});

bot.command('bcpin', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return;
  const parsed = parseBcArgs(ctx, '/bcpin');
  if (!parsed) return ctx.reply('<blockquote>❌ <b>Cara /bcpin:</b>\n1. Reply pesan lalu ketik /bcpin\n2. Atau: /bcpin &lt;teks&gt;\n\n📌 Pesan akan otomatis di-pin!</blockquote>', { parse_mode: 'HTML' });
  const adminId = ctx.from.id;
  const users = readDb(USERS_FILE, []);
  const chats = getBotChats();
  const modeLabel = parsed.reply ? '📎 Reply' : '✏️ Teks';
  const selMsg = await ctx.reply(
    `<blockquote>📌 <b>PILIH TARGET BROADCAST + PIN</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📝 Mode     : ${modeLabel}\n👥 Users    : ${users.length}\n📡 Channel/Grup: ${Object.keys(chats).length}\n📌 Auto-pin : AKTIF\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n<i>Centang target lalu tekan GAS KIRIM</i></blockquote>`,
    { parse_mode: 'HTML', ...bcSelectionKeyboard(adminId, true, false) }
  );
  bcPendingState.set(adminId, {
    plainText: parsed.plainText,
    entities: parsed.plainEntities,
    replyChatId: parsed.reply ? ctx.chat.id : null,
    replyMsgId: parsed.reply ? parsed.reply.message_id : null,
    doPin: true,
    toUser: true,
    toChannel: false,
    selMsgId: selMsg.message_id,
    chatCtxId: ctx.chat.id,
  });
  setTimeout(() => bcPendingState.delete(adminId), 300000);
});

bot.action(/^bc_tu_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const adminId = parseInt(ctx.match[1]);
  if (ctx.from.id !== adminId && !isAdmin(ctx.from.id)) return;
  const state = bcPendingState.get(adminId);
  if (!state) return ctx.answerCbQuery('❌ Sesi broadcast sudah habis.', { show_alert: true });
  state.toUser = !state.toUser;
  bcPendingState.set(adminId, state);
  try { await ctx.editMessageReplyMarkup(bcSelectionKeyboard(adminId, state.toUser, state.toChannel).reply_markup); } catch {}
});

bot.action(/^bc_tc_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const adminId = parseInt(ctx.match[1]);
  if (ctx.from.id !== adminId && !isAdmin(ctx.from.id)) return;
  const state = bcPendingState.get(adminId);
  if (!state) return ctx.answerCbQuery('❌ Sesi broadcast sudah habis.', { show_alert: true });
  state.toChannel = !state.toChannel;
  bcPendingState.set(adminId, state);
  try { await ctx.editMessageReplyMarkup(bcSelectionKeyboard(adminId, state.toUser, state.toChannel).reply_markup); } catch {}
});

bot.action(/^bc_go_(\d+)$/, async (ctx) => {
  await safeAnswer(ctx);
  const adminId = parseInt(ctx.match[1]);
  if (ctx.from.id !== adminId && !isAdmin(ctx.from.id)) return;
  const state = bcPendingState.get(adminId);
  if (!state) return ctx.answerCbQuery('❌ Sesi broadcast sudah habis.', { show_alert: true });
  if (!state.toUser && !state.toChannel) return ctx.answerCbQuery('❌ Pilih minimal satu target dulu!', { show_alert: true });
  bcPendingState.delete(adminId);

  const users = readDb(USERS_FILE, []);
  const chats = getBotChats();
  const pinLine = state.doPin ? '\n📌 Auto-pin: AKTIF' : '';
  const targetLabel = [state.toUser ? `👥 User (${users.length})` : '', state.toChannel ? `📡 Channel/Grup (${Object.keys(chats).length})` : ''].filter(Boolean).join(' + ');

  let statusMsg;
  try {
    await ctx.editMessageText(
      `<blockquote>🚀 <b>BROADCAST BERJALAN...</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🎯 Target : ${targetLabel}${pinLine}\n⏳ Mohon tunggu...</blockquote>`,
      { parse_mode: 'HTML' }
    );
    statusMsg = state.selMsgId;
  } catch {}

  const statusMsgId = statusMsg || state.selMsgId;
  const chatCtxId = state.chatCtxId;

  ;(async () => {
    let totalOk = 0; let totalFail = 0; let totalSkip = 0; let totalTarget = 0;
    if (state.toUser && users.length) {
      const r = await runBroadcastToUsers(users, chatCtxId, statusMsgId, state.replyChatId, state.replyMsgId, state.plainText, state.entities, state.doPin);
      totalOk += r.ok; totalFail += r.fail; totalSkip += r.skipped || 0; totalTarget += r.total;
    }
    if (state.toChannel && Object.keys(chats).length) {
      const r = await runBroadcastToChannels(chats, chatCtxId, statusMsgId, state.replyChatId, state.replyMsgId, state.plainText, state.entities);
      totalOk += r.ok; totalFail += r.fail; totalTarget += r.total;
    }
    try {
      await sendRichTelegramEditMessage(chatCtxId, statusMsgId, null,
        `<blockquote>📢 <b>BROADCAST SELESAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🎯 Target  : ${targetLabel}\n👥 Total   : ${totalTarget}\n✅ Sukses  : ${totalOk}\n🚫 Blacklist dilewati : ${totalSkip}\n❌ Gagal   : ${totalFail}${pinLine}\n⏰ Waktu   : ${nowId()}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
        { parse_mode: 'HTML' });
    } catch {}
  })();
});

// ═══════════════════════════════════════════
//  MESSAGE HANDLER : STATE MACHINES
// ═══════════════════════════════════════════

bot.on('document', async (ctx, next) => {
  const uid = ctx.from.id;
  const state = cekbioState.get(String(uid));
  if (!state) return next();

  const doc = ctx.message?.document;
  const name = String(doc?.file_name || '');
  if (!/\.txt$/i.test(name)) {
    return ctx.reply(
      `<blockquote>📎 <b>FILE TIDAK DIDUKUNG</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKirim file <b>.txt</b> saja untuk CEK BIO.</blockquote>`,
      { parse_mode: 'HTML' }
    );
  }

  const size = Number(doc?.file_size || 0);
  if (size > 2 * 1024 * 1024) {
    return ctx.reply(
      `<blockquote>📦 <b>FILE TERLALU BESAR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nMaksimal file <b>2 MB</b>.</blockquote>`,
      { parse_mode: 'HTML' }
    );
  }

  cekbioState.delete(String(uid));

  try {
    const link = await bot.telegram.getFileLink(doc.file_id);
    const res = await axios.get(String(link), {
      responseType: 'arraybuffer',
      timeout: 20000,
      maxContentLength: 2 * 1024 * 1024,
      maxBodyLength: 2 * 1024 * 1024,
    });
    const raw = extractCekbioRawTextFromFile(res.data);

    const nums = [...new Set(
      String(raw)
        .split(/[\n\r,;]+/)
        .map(normWaNumber)
        .filter(n => n.length >= 8 && n.length <= 15)
    )];

    if (!nums.length) {
      return ctx.reply(
        `<blockquote>❌ <b>FILE KOSONG / NOMOR TIDAK KEBACA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nCek lagi isi file. Format paling aman: <code>628xxxxxxxxxx</code>, satu nomor per baris.</blockquote>`,
        { parse_mode: 'HTML' }
      );
    }

    if (nums.length > CEKBIO_MAX_PER_REQUEST) {
      return ctx.reply(
        `<blockquote>❌ <b>KEBANYAKAN NOMOR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nFile berisi <b>${nums.length.toLocaleString('id-ID')}</b> nomor.\nBatasnya <b>${CEKBIO_MAX_PER_REQUEST.toLocaleString('id-ID')}</b> nomor.</blockquote>`,
        { parse_mode: 'HTML' }
      );
    }

    await sendRichTelegramMessage(
      ctx.chat.id,
      `<blockquote>📎 <b>FILE DITERIMA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📄 ${esc(name)}\n📱 ${nums.length.toLocaleString('id-ID')} nomor siap dicek.\n⏳ Mulai proses...</blockquote>`,
      {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[btn('📡 MONITOR', 'cekbio_monitor', 'primary')]] },
        loadingText: 'Memproses File CEK BIO',
      }
    );

    // Feed the normalized raw list into the existing CEKBIO engine.
    return processCekBio(ctx, uid, state.chatId || ctx.chat.id, nums.join('\n'));
  } catch (e) {
    return ctx.reply(
      `<blockquote>❌ <b>GAGAL BACA FILE</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n${esc(String(e?.message || 'File tidak bisa dibaca').slice(0, 160))}</blockquote>`,
      { parse_mode: 'HTML' }
    );
  }
});

bot.on('text', async (ctx, next) => {
  const uid = ctx.from.id;
  const text = ctx.message.text;

  // Edit MT (FIX / OTP) : nunggu teks baru dari admin
  if (tplEditState.has(uid)) {
    const est = tplEditState.get(uid);
    const t = text.trim();
    if (t.toLowerCase() === '/cancel' || t.toLowerCase() === 'batal') {
      tplEditState.delete(uid);
      return sendRichTelegramMessage(ctx.chat.id,
        `<blockquote>❌ <b>EDIT MT DIBATALKAN</b></blockquote>`,
        { parse_mode: 'HTML', loadingText: 'Membatalkan Edit MT' }
      );
    }
    if (!isAdmin(uid) || t.startsWith('/')) { tplEditState.delete(uid); return next(); }
    tplEditState.delete(uid);
    try {
      const saved = tplSave(est.kind, est.slot, est.field, text, uid);
      await tplSavedMessage(ctx.chat.id, est.kind, est.slot, est.field, saved);
    } catch (e) {
      return ctx.reply(`❌ Gagal simpan: ${esc(e?.message || 'error')}`, { parse_mode: 'HTML' });
    }
    return;
  }

  // Order search state
  if (orderSearchState.has(uid)) {
    if (text.trim().toLowerCase() === '/cancel' || text.trim().toLowerCase() === 'batal') {
      orderSearchState.delete(uid);
      return sendRichTelegramMessage(ctx.chat.id,
        `<blockquote>❌ <b>PENCARIAN ORDER DIBATALKAN</b></blockquote>`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('📊 Dashboard', 'menu_dashboard', 'primary')]] }, loadingText: 'Memuat Pencarian Order' }
      );
    }
    if (!text.startsWith('/')) return handleOrderSearchInput(ctx, text);
  }

  // WD state
  if (wdState.has(uid)) {
    const state = wdState.get(uid);
    if (state.step === 'method') {
      const method = text.trim();
      if (!method.includes('|')) {
        return ctx.reply(
          `<blockquote>❌ Format rekening salah!\nGunakan: <code>BANK|NOMOR|ATAS_NAMA</code>\nContoh: <code>BCA|1234567890|Budi</code></blockquote>`,
          { parse_mode: 'HTML' });
      }
      wdState.delete(uid);
      const wdId = createWdRequest(uid, ctx.from.username, state.amount, method);
      await ctx.reply(
        `<blockquote>✅ <b>PERMINTAAN WD DIKIRIM!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🆔 WD ID   : <code>${esc(wdId)}</code>\n💰 Jumlah  : ${rupiah(state.amount)}\n🏦 Rekening: ${esc(method)}\n\n⏳ Menunggu proses dari owner.\n⏰ ${nowId()}</blockquote>`,
        { parse_mode: 'HTML' });
      const owners = readDb(OWNERS_FILE, [OWNER_ID]);
      for (const ownerId of owners) {
        try {
          await sendRichTelegramMessage(ownerId,
            `<blockquote>💸 <b>WD REQUEST BARU</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n👤 ${uid}${ctx.from.username ? ` @${esc(ctx.from.username)}` : ''}\n💰 ${rupiah(state.amount)}\n🏦 ${esc(method)}\n🆔 <code>${esc(wdId)}</code></blockquote>`,
            { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
              [btn('✅ ACC WD', `wd_acc_${wdId}`, 'success'), btn('❌ TOLAK', `wd_rej_${wdId}`, 'danger')],
            ]}});
        } catch {}
      }
      return;
    }
  }

  // Reward edit state
  if (rewardEditState.has(uid)) {
    if (!isOwner(uid)) { rewardEditState.delete(uid); return next(); }
    const field = rewardEditState.get(uid);
    rewardEditState.delete(uid);
    if (field === 'rate') {
      const val = parseFloat(text.trim().replace(',', '.'));
      if (isNaN(val) || val <= 0 || val > 100) return ctx.reply('❌ Rate harus angka 1-100.');
      setSetting('reward_rate', val);
      await ctx.reply(`✅ Rate reward diubah ke <b>${val}%</b>`, { parse_mode: 'HTML' });
      await notifyChannel(`<blockquote>📈 <b>UPDATE RATE REWARD!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nRate bonus saldo referral diubah ke <b>${val}%</b>\nBerlaku untuk pembelian premium berikutnya.\n⏰ ${nowId()}</blockquote>`);
      const users = readDb(USERS_FILE, []);
      ;(async () => {
        for (const u of users) {
          if (isBroadcastBlockedUser(u)) continue;
          try {
            await sendRichTelegramMessage(u.id,
              `<blockquote>📈 <b>UPDATE RATE REWARD!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nRate bonus saldo referral diubah ke <b>${val}%</b>\nArtinya jika ajakanmu beli prem → kamu dapat ${val}% bonus saldo!\n\n🔗 Cek referral: /reflink</blockquote>`,
              { parse_mode: 'HTML' });
          } catch {}
          await new Promise(r => setTimeout(r, 50));
        }
      })();
      return;
    }
    if (field === 'minwd') {
      const val = parseInt(text.trim().replace(/\D/g, ''));
      if (isNaN(val) || val <= 0) return ctx.reply('❌ Nominal tidak valid.');
      setSetting('reward_min_wd', val);
      await ctx.reply(`✅ Min. WD diubah ke <b>${rupiah(val)}</b>`, { parse_mode: 'HTML' });
      return;
    }
    return next();
  }

  // Uprice edit state
  if (upriceEditState.has(uid)) {
    if (!isOwner(uid)) { upriceEditState.delete(uid); return next(); }
    const state = upriceEditState.get(uid);
    if (state.step === 'price') {
      const amount = parseInt(text.trim().replace(/\D/g, ''));
      if (!isNaN(amount) && amount > 0) {
        const p = loadPricing()[state.key];
        if (p) {
          savePriceOverride(state.key, { amount }); upriceEditState.delete(uid);
          return ctx.reply(`✅ Harga <b>${esc(p.label)}</b> → ${rupiah(amount)} | ⏱ ${hoursLabel(state.hours || p.hours)}`, { parse_mode: 'HTML', ...buildUpriceMenu() });
        }
      }
      upriceEditState.delete(uid); return next();
    }
    if (state.step === 'dur_custom_jam') {
      const h = parseInt(text.trim());
      if (!isNaN(h) && h > 0) {
        savePriceOverride(state.key, { hours: h, days: null }); upriceEditState.set(uid, { ...state, step: 'price', hours: h });
        return ctx.reply(`✅ Durasi: ${h} Jam\n\nSekarang ketik nominal harga baru (angka saja):\nContoh: <code>5000</code>`, { parse_mode: 'HTML' });
      }
      upriceEditState.delete(uid); return next();
    }
    if (state.step === 'dur_custom_hari') {
      const d = parseInt(text.trim());
      if (!isNaN(d) && d > 0) {
        const h = d * 24; savePriceOverride(state.key, { hours: h, days: d }); upriceEditState.set(uid, { ...state, step: 'price', hours: h });
        return ctx.reply(`✅ Durasi: ${d} Hari\n\nSekarang ketik nominal harga baru (angka saja):\nContoh: <code>10000</code>`, { parse_mode: 'HTML' });
      }
      upriceEditState.delete(uid); return next();
    }
    return next();
  }

  // ── Owner: state menunggu nomor sender WA ──────────────────────
  if (waAddState.has(uid)) {
    waAddState.delete(uid);
    if (!text.startsWith('/') && isOwner(uid)) return beginPairing(ctx, text);
    return next();
  }

  // ── Cek Bio : state menunggu daftar nomor ─────────────────────
  if (cekbioState.has(String(uid))) {
    const state = cekbioState.get(String(uid));
    cekbioState.delete(String(uid));
    if (!text.startsWith('/')) {
      return processCekBio(ctx, uid, state.chatId || ctx.chat.id, text);
    }
    return next();
  }

  // ── Deteksi nomor telepon tanpa command /fix ──────────────────
  if (!text.startsWith('/') && looksLikePhone(text)) {
    if (!await requireJoined(ctx)) return;
    if (!hasFixAccess(uid)) {
      // Diam saja : user belum punya akses, jangan spam
      return next();
    }
    const nomor = normalizePhoneText(text);
    if (nomor.length < 6) return next();
    pendingPhoneConfirm.set(uid, { nomor, chatId: ctx.chat.id, textMsgId: ctx.message.message_id });
    await ctx.reply(
      `<blockquote>📱 <b>FIX NOMOR INI?</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📞 Nomor: <code>${esc(nomor)}</code>\n\nKirim banding ke WhatsApp untuk nomor ini?</blockquote>`,
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
        [btn('✅ Ya, Fix Sekarang!', 'confirm_fix_yes', 'success'), btn('❌ Batal', 'confirm_fix_no', 'danger')],
      ]}}
    );
    return;
  }

  return next();
});

// ═══════════════════════════════════════════
//  /backup : KIRIM DATABASE DALAM ZIP
// ═══════════════════════════════════════════
bot.command('backup', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const waiting = await ctx.reply(`<blockquote>📦 <b>BACKUP DATABASE</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏳ Mengemas file database...</blockquote>`, { parse_mode: 'HTML' });
  try {
    const { default: archiver } = await import('archiver');
    const tmpZip = `/tmp/backup_${Date.now()}.zip`;
    // light = true: tanpa foto bukti transfer, dipakai kalau zip lengkap lebih dari batas upload bot Telegram (50 MB)
    const makeZip = (light) => new Promise((resolve, reject) => {
      const output = fs.createWriteStream(tmpZip);
      const archive = archiver('zip', { zlib: { level: 9 } });
      output.on('close', resolve);
      archive.on('error', reject);
      archive.pipe(output);
      const addedNames = new Set();
      const addZipFile = (filePath, zipName) => {
        try {
          if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return;
          if (addedNames.has(zipName)) return;
          addedNames.add(zipName);
          archive.file(filePath, { name: zipName });
        } catch {}
      };

      // File penting root panel (termasuk modul baru: manualpay, downloader, textclean)
      const rootNames = new Set(['index.js', 'config.js', 'settings.js', 'ai.js', 'package.json', 'package-lock.json',
        'manualpay.js', 'downloader.js', 'textclean.js']);
      try {
        for (const f of fs.readdirSync(process.cwd())) if (/\.(js|json)$/i.test(f)) rootNames.add(f);
      } catch {}
      for (const name of rootNames) addZipFile(path.join(process.cwd(), name), name);
      // QRIS di lokasi lain (di luar folder assets) tetap ikut
      try {
        const q = MANUALPAY.QRIS_IMAGE;
        if (q && !/^https?:\/\//i.test(q) && fs.existsSync(q) && !path.resolve(q).startsWith(path.resolve(process.cwd(), 'assets') + path.sep)) {
          addZipFile(q, `assets/${path.basename(q)}`);
        }
      } catch {}

      // Hanya aset QRIS yang ikut backup. Folder sessions sengaja tidak disertakan.
      for (const dir of ['assets']) {
        try {
          const full = path.join(process.cwd(), dir);
          if (fs.existsSync(full) && fs.statSync(full).isDirectory()) archive.directory(full, dir);
        } catch {}
      }

      // Folder database lengkap
      let dbDirAdded = false;
      try {
        if (DB_DIR && fs.existsSync(DB_DIR) && fs.statSync(DB_DIR).isDirectory()) {
          archive.directory(DB_DIR, 'database', light
            ? (entry) => (/(^|\/)manual_proofs(\/|$)/.test(String(entry.name)) ? false : entry)
            : undefined);
          dbDirAdded = true;
        }
      } catch {}

      // Fallback: kalau ada file DB di luar DB_DIR tetap ikut masuk folder database
      const dbFiles = [
        PREMIUM_FILE, ADMIN_FILE, OWNERS_FILE, SMTP_FILE, SMTP_STATS_FILE,
        USERS_FILE, PRICING_FILE, HISTORY_DB, SETTINGS_DB, REFERRAL_FILE,
        ORDERS_FILE, WD_FILE, BAN_FILE, REDEEM_FILE, MAINTENANCE_FILE,
        BOT_CHATS_FILE, DAILY_USAGE_FILE, PROMO_FILE,
      ];
      for (const f of dbFiles) {
        try {
          if (!fs.existsSync(f)) continue;
          if (dbDirAdded && path.resolve(f).startsWith(path.resolve(DB_DIR) + path.sep)) continue;
          addZipFile(f, `database/${path.basename(f)}`);
        } catch {}
      }
      archive.finalize();
    });
    await makeZip(false);
    let lightBackup = false;
    if (fs.statSync(tmpZip).size > 49 * 1024 * 1024) { await makeZip(true); lightBackup = true; }
    const zipBuf = fs.readFileSync(tmpZip);
    try { fs.unlinkSync(tmpZip); } catch {}
    await bot.telegram.deleteMessage(waiting.chat.id, waiting.message_id);
    await ctx.replyWithDocument(
      { source: zipBuf, filename: `backup_${new Date().toISOString().slice(0,10)}.zip` },
      { caption: `<blockquote>✅ <b>BACKUP BERHASIL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📦 Kode bot, config, QRIS (assets), dan folder database sudah dikemas. Folder session tidak disertakan${lightBackup ? '\n⚠️ Ukuran terlalu besar, foto bukti transfer tidak ikut. Ambil manual dari database/manual_proofs.' : ''}\n⏰ ${nowId()}</blockquote>`, parse_mode: 'HTML' }
    );
  } catch (e) {
    try { await bot.telegram.deleteMessage(waiting.chat.id, waiting.message_id); } catch {}
    await ctx.reply(
      `<blockquote>❌ <b>BACKUP GAGAL</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⚠️ Error: ${esc(e.message?.slice(0, 100) || 'unknown')}\n\nPastikan package <code>archiver</code> sudah terinstall:\n<code>npm install archiver</code></blockquote>`,
      { parse_mode: 'HTML' }
    );
  }
});

// ═══════════════════════════════════════════
//  /rdb : RESET DATABASE (HAPUS USER/GRUP BLOK/KICK)
// ═══════════════════════════════════════════
bot.command('rdb', async (ctx) => {
  if (!isOwner(ctx.from.id)) return ctx.reply('❌ Hanya owner.');
  const waitMsg = await ctx.reply(
    `<blockquote>🧹 <b>RESET DATABASE</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏳ Berjalan di latar belakang...\nBot tetap aktif, kamu akan dinotif saat selesai.</blockquote>`,
    { parse_mode: 'HTML' }
  );
  const ownerChatId = ctx.chat.id;
  const waitMsgId = waitMsg.message_id;

  // Jalankan di background : tidak block event loop bot
  ;(async () => {
    const users = readDb(USERS_FILE, []);
    const botChats = readDb(BOT_CHATS_FILE, {});
    let removedUsers = 0;
    let removedChats = 0;
    const activeUsers = [];

    // Cek tiap user : hapus jika blokir bot
    for (const u of users) {
      try {
        await bot.telegram.sendChatAction(u.id, 'typing');
        activeUsers.push(u);
      } catch (e) {
        const errCode = e?.response?.error_code;
        if (errCode === 403 || errCode === 400) {
          removedUsers++;
        } else {
          activeUsers.push(u);
        }
      }
      await new Promise(r => setTimeout(r, 100));
    }

    // Cek grup/channel : hapus jika bot dikick
    const activeChats = {};
    let botId;
    try { botId = (await bot.telegram.getMe()).id; } catch {}
    for (const [chatId, info] of Object.entries(botChats)) {
      try {
        if (botId) {
          const me = await bot.telegram.getChatMember(chatId, botId);
          if (['member','administrator','creator'].includes(me.status)) {
            activeChats[chatId] = info;
          } else {
            removedChats++;
          }
        } else {
          activeChats[chatId] = info;
        }
      } catch {
        removedChats++;
      }
      await new Promise(r => setTimeout(r, 150));
    }

    writeDb(USERS_FILE, activeUsers);
    writeDb(BOT_CHATS_FILE, activeChats);

    try { await bot.telegram.deleteMessage(ownerChatId, waitMsgId); } catch {}
    try {
      await sendRichTelegramMessage(ownerChatId,
        `<blockquote>✅ <b>RESET DATABASE SELESAI</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n👥 User aktif    : ${activeUsers.length}\n🗑 User dihapus  : ${removedUsers} (blokir bot)\n💬 Chat aktif    : ${Object.keys(activeChats).length}\n🗑 Chat dihapus  : ${removedChats} (bot dikick)\n⏰ ${nowId()}</blockquote>`,
        { parse_mode: 'HTML' }
      );
    } catch {}
    await notifyChannel(`<blockquote>🧹 <b>RDB : RESET DATABASE</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🗑 User dihapus: ${removedUsers}\n🗑 Chat dihapus: ${removedChats}\n⏰ ${nowId()}</blockquote>`);
  })().catch(e => {
    sendRichTelegramMessage(ownerChatId, `❌ RDB error: ${e.message}`).catch(() => {});
  });
});

// ═══════════════════════════════════════════
//  /promo : SISTEM PROMO DISKON (OWNER ONLY)
// ═══════════════════════════════════════════
const promoState = new Map(); // uid -> { step, discount }

bot.command('promo', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('❌ Hanya admin/owner.');
  const promo = getPromo();
  const statusText = promo.active
    ? `\n🔥 <b>PROMO AKTIF: ${promo.discount}% : ${promo.hoursLeft || '?'}j tersisa</b>\n`
    : '\n⬛ Tidak ada promo aktif\n';

  await ctx.reply(
    `<blockquote>🎉 <b>SISTEM PROMO</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬${statusText}▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nPilih diskon promo:</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
      [btn('10%', 'promo_10', 'success'), btn('25%', 'promo_25', 'success'), btn('35%', 'promo_35', 'success')],
      [btn('45%', 'promo_45', 'primary'), btn('55%', 'promo_55', 'primary'), btn('70%', 'promo_70', 'primary')],
      [btn('80%', 'promo_80', 'danger'), btn('90%', 'promo_90', 'danger'), btn('95%', 'promo_95', 'danger')],
      [btn('🗑 HAPUS PROMO', 'promo_hapus', 'danger')],
    ]}}
  );
});

async function activatePromo(ctx, discount) {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  promoState.set(ctx.from.id, { step: 'ask_hours', discount });
  try { await ctx.deleteMessage(); } catch {}
  await ctx.reply(
    `<blockquote>🎉 <b>PROMO ${discount}%</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nMau promo berapa jam?\n\nKetik angka jam, contoh: <code>1</code> = 1 jam, <code>24</code> = 24 jam</blockquote>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('❌ Batal', 'promo_batal', 'danger')]] } }
  );
}

bot.action('promo_10', ctx => activatePromo(ctx, 10));
bot.action('promo_25', ctx => activatePromo(ctx, 25));
bot.action('promo_35', ctx => activatePromo(ctx, 35));
bot.action('promo_45', ctx => activatePromo(ctx, 45));
bot.action('promo_55', ctx => activatePromo(ctx, 55));
bot.action('promo_70', ctx => activatePromo(ctx, 70));
bot.action('promo_80', ctx => activatePromo(ctx, 80));
bot.action('promo_90', ctx => activatePromo(ctx, 90));
bot.action('promo_95', ctx => activatePromo(ctx, 95));

bot.action('promo_hapus', async (ctx) => {
  await safeAnswer(ctx);
  if (!isAdmin(ctx.from.id)) return;
  savePromo({ active: false });
  try { await ctx.deleteMessage(); } catch {}
  await ctx.reply(
    `<blockquote>✅ <b>PROMO DIHAPUS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nSemua harga kembali normal.\n⏰ ${nowId()}</blockquote>`,
    { parse_mode: 'HTML' }
  );
  // Broadcast ke semua user promo berakhir
  const users = readDb(USERS_FILE, []);
  const bcText = `<blockquote>⏰ <b>PROMO TELAH BERAKHIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nHarga kembali ke normal.\nGunakan /start → BUY PREM untuk beli!\n⏰ ${nowId()}</blockquote>`;
  ;(async () => {
    for (const u of users) {
      if (isBroadcastBlockedUser(u)) continue;
      try { await sendRichTelegramMessage(u.id, bcText, { parse_mode: 'HTML' }); } catch {}
      await new Promise(r => setTimeout(r, 50));
    }
  })();
  await notifyChannel(`<blockquote>⏰ <b>PROMO BERAKHIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nHarga kembali normal.\n⏰ ${nowId()}</blockquote>`);
});

bot.action('promo_batal', async (ctx) => {
  await safeAnswer(ctx);
  promoState.delete(ctx.from.id);
  try { await ctx.deleteMessage(); } catch {}
  await ctx.reply('❌ Promo dibatalkan.');
});

// Tangkap input jam promo dari user (setelah memilih %)
const _origPromoMiddleware = async (ctx, next) => {
  const uid = ctx.from?.id;
  if (!uid) return next();
  const state = promoState.get(uid);
  if (!state || state.step !== 'ask_hours') return next();
  if (!ctx.message?.text) return next();
  const hours = parseInt(ctx.message.text.trim());
  if (isNaN(hours) || hours < 1) {
    return ctx.reply('⚠️ Masukkan angka jam yang valid. Contoh: <code>1</code>', { parse_mode: 'HTML' });
  }
  promoState.delete(uid);

  const discount = state.discount;
  const expiresAt = Date.now() + hours * 3600000;
  savePromo({ active: true, discount, expiresAt, hoursLeft: hours });

  await ctx.reply(
    `<blockquote>🎉 <b>PROMO AKTIF!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n🔥 Diskon  : <b>${discount}%</b>\n⏱ Durasi   : <b>${hours} jam</b>\n⏰ Berakhir : ${new Date(expiresAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬</blockquote>`,
    { parse_mode: 'HTML' }
  );

  // Broadcast ke semua user
  const users = readDb(USERS_FILE, []);
  const pricing = loadPricing();
  let priceList = '';
  for (const k of Object.keys(pricing)) {
    const p = pricing[k];
    const ep = Math.floor(p.amount * (1 - discount / 100));
    priceList += `📦 ${esc(p.label)}: <s>${rupiah(p.amount)}</s> → <b>${rupiah(ep)}</b>\n`;
  }
  const bcText =
    `<blockquote>🎉 <b>PROMO SPESIAL ${discount}% OFF!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏱ Hanya selama <b>${hours} jam</b>!\n\n${priceList}▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📌 Ketik /start → 💰 BUY PREM sekarang!</blockquote>`;
  ;(async () => {
    for (const u of users) {
      if (isBroadcastBlockedUser(u)) continue;
      try { await sendRichTelegramMessage(u.id, bcText, { parse_mode: 'HTML' }); } catch {}
      await new Promise(r => setTimeout(r, 50));
    }
  })();
  await notifyChannel(`<blockquote>🎉 <b>PROMO AKTIF ${discount}%!</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n⏱ Durasi: ${hours} jam\n${priceList}⏰ ${nowId()}</blockquote>`);

  // Auto hapus promo setelah durasi
  setTimeout(async () => {
    const cur = getPromo();
    if (cur.active && cur.discount === discount && cur.expiresAt === expiresAt) {
      savePromo({ active: false });
      const endText = `<blockquote>⏰ <b>PROMO ${discount}% TELAH BERAKHIR</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nHarga kembali normal.\n⏰ ${nowId()}</blockquote>`;
      ;(async () => {
        for (const u of users) {
          if (isBroadcastBlockedUser(u)) continue;
          try { await sendRichTelegramMessage(u.id, endText, { parse_mode: 'HTML' }); } catch {}
          await new Promise(r => setTimeout(r, 50));
        }
      })();
      await notifyChannel(endText);
    }
  }, hours * 3600000);

  return; // sudah dihandle, jangan lanjut ke next()
};

// Inject promo middleware sebelum on('text')
bot.use(_origPromoMiddleware);

// ═══════════════════════════════════════════
//  ERROR HANDLER
// ═══════════════════════════════════════════
manualPay = initManualPay({
  bot, getOrders, saveOrder, deleteOrder,
  upsertTransactionHistory, getHistoryEntries, finalizePaidOrder,
  loadPricing, getEffectivePrice, genOrderId, hoursLabel,
  esc, rupiah, btn, safeAnswer,
  sendRichTelegramMessage, notifyQrisCreated,
  CONTACT_ADMIN_1, OWNER_ID, isOwner,
  BAILEYS_LOG, WA_PAIRING_CODE, richDelay, warmRichImage,
});

initDownloader({
  bot, editMenu, safeAnswer, esc, btn, btnUrl,
  isPremium, isOwner, readDb, writeDb, DAILY_USAGE_FILE, getTodayKey,
});

bot.catch((err, ctx) => {
  console.error('❌ Bot error:', err?.message || err);
  try { ctx.reply('❌ Ada error di prosesnya sistem.').catch(() => {}); } catch {}
});

// ═══════════════════════════════════════════
//  INIT & START
// ═══════════════════════════════════════════
function initAllDb() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  initFile(PREMIUM_FILE, {}); initFile(ADMIN_FILE, []);
  initFile(OWNERS_FILE, [OWNER_ID]); initFile(SMTP_FILE, []);
  initFile(USERS_FILE, []); initFile(PRICING_FILE, {});
  initFile(HISTORY_DB, []); initFile(SETTINGS_DB, { cooldown_duration: 60000 });
  initFile(REFERRAL_FILE, {}); initFile(ORDERS_FILE, {}); initFile(WD_FILE, {});
  initFile(BAN_FILE, {}); initFile(REDEEM_FILE, {}); initFile(SMTP_STATS_FILE, {});
  initFile(MAINTENANCE_FILE, { active: false, reason: '' });
  initFile(MONITOR_FILE, {
    emailTemplate: DEFAULT_FIX_EMAIL_TEMPLATE,
    emailSubject: DEFAULT_FIX_EMAIL_SUBJECT,
    templateUpdatedAt: null,
    subjectUpdatedAt: null,
    templateUpdatedBy: null,
    runtime: null,
    activeMonitors: {},
    lastUpdatedAt: null,
  });
  initFile(DAILY_USAGE_FILE, {}); initFile(PROMO_FILE, { active: false });
  initFile(TEMPLATES_FILE, {});
}

async function setMyBotCommands() {
  try {
    await bot.telegram.setMyCommands([
      { command: 'start',    description: '𝐌𝐞𝐦𝐮𝐥𝐚𝐢 𝐁𝐨𝐭' },
      { command: 'fix',      description: '𝐅𝐢𝐱 𝐌𝐞𝐫𝐚𝐡 𝐖𝐡𝐚𝐭𝐬𝐀𝐩𝐩' },
      { command: 'risetotp', description: '𝐑𝐢𝐬𝐞𝐭 𝐎𝐓𝐏 𝐖𝐡𝐚𝐭𝐬𝐀𝐩𝐩' },
      { command: 'cekbio',   description: '𝐂𝐞𝐤 𝐁𝐢𝐨 / 𝐂𝐞𝐤 𝐖𝐀 𝐓𝐞𝐫𝐝𝐚𝐟𝐭𝐚𝐫' },
      { command: 'statuswa', description: '𝐒𝐭𝐚𝐭𝐮𝐬 𝐒𝐞𝐧𝐝𝐞𝐫 𝐖𝐀' },
      { command: 'addsmtp',  description: '𝐓𝐚𝐦𝐛𝐚𝐡 𝐒𝐞𝐧𝐝𝐞𝐫 𝐒𝐞𝐧𝐝𝐢𝐫𝐢' },
      { command: 'listsmtp', description: '𝐋𝐢𝐡𝐚𝐭 𝐒𝐞𝐧𝐝𝐞𝐫 𝐊𝐚𝐦𝐮' },
      { command: 'reflink',   description: '𝐋𝐢𝐧𝐤 𝐑𝐞𝐟𝐞𝐫𝐚𝐥' },
      { command: 'dashboard',  description: '𝐃𝐚𝐬𝐡𝐛𝐨𝐚𝐫𝐝 𝐒𝐭𝐚𝐭𝐢𝐬𝐭𝐢𝐤' },
      { command: 'history',    description: '𝐑𝐢𝐰𝐚𝐲𝐚𝐭 𝐓𝐫𝐚𝐧𝐬𝐚𝐤𝐬𝐢' },
      { command: 'order',      description: '𝐂𝐚𝐫𝐢 𝐎𝐫𝐝𝐞𝐫' },
      { command: 'profile',    description: '𝐏𝐫𝐨𝐟𝐢𝐥 𝐀𝐤𝐮𝐧' },
      { command: 'redem',      description: '𝐊𝐥𝐚𝐢𝐦 𝐊𝐨𝐝𝐞 𝐇𝐚𝐝𝐢𝐚𝐡' },
      { command: 'infc',     description: '𝐁𝐚𝐧𝐭𝐮𝐚𝐧 𝐂𝐨𝐦𝐦𝐚𝐧𝐝' },
    ]);
    await bot.telegram.setMyCommands([
      { command: 'start',    description: '𝐌𝐞𝐦𝐮𝐥𝐚𝐢 𝐁𝐨𝐭' },
      { command: 'fix',      description: '𝐅𝐢𝐱 𝐌𝐞𝐫𝐚𝐡 𝐖𝐡𝐚𝐭𝐬𝐀𝐩𝐩' },
      { command: 'risetotp', description: '𝐑𝐢𝐬𝐞𝐭 𝐎𝐓𝐏 𝐖𝐡𝐚𝐭𝐬𝐀𝐩𝐩' },
      { command: 'mee',      description: '𝐏𝐚𝐧𝐞𝐥 𝐎𝐰𝐧𝐞𝐫' },
      { command: 'infc',     description: '𝐁𝐚𝐧𝐭𝐮𝐚𝐧 & 𝐏𝐚𝐧𝐝𝐮𝐚𝐧' },
      { command: 'bc',       description: '𝐁𝐫𝐨𝐚𝐝𝐜𝐚𝐬𝐭 𝐔𝐬𝐞𝐫' },
      { command: 'bcpin',    description: '𝐁𝐫𝐨𝐚𝐝𝐜𝐚𝐬𝐭 + 𝐏𝐢𝐧' },
      { command: 'addprem',  description: '𝐓𝐚𝐦𝐛𝐚𝐡 𝐏𝐫𝐞𝐦𝐢𝐮𝐦' },
      { command: 'addsmtp',  description: '𝐓𝐚𝐦𝐛𝐚𝐡 𝐒𝐌𝐓𝐏' },
      { command: 'cekbio',   description: '𝐂𝐞𝐤 𝐁𝐢𝐨 / 𝐂𝐞𝐤 𝐖𝐀 𝐓𝐞𝐫𝐝𝐚𝐟𝐭𝐚𝐫' },
      { command: 'addwa',    description: '𝐏𝐚𝐢𝐫𝐢𝐧𝐠 𝐒𝐞𝐧𝐝𝐞𝐫 𝐖𝐀' },
      { command: 'delwa',    description: '𝐇𝐚𝐩𝐮𝐬 𝐒𝐞𝐧𝐝𝐞𝐫 𝐖𝐀' },
      { command: 'listwa',   description: '𝐃𝐚𝐟𝐭𝐚𝐫 𝐒𝐞𝐧𝐝𝐞𝐫 𝐖𝐀' },
      { command: 'cekraw',   description: '𝐃𝐚𝐭𝐚 𝐌𝐞𝐧𝐭𝐚𝐡 𝐖𝐀 (𝐃𝐞𝐛𝐮𝐠)' },
      { command: 'cr',       description: '𝐁𝐮𝐚𝐭 𝐊𝐨𝐝𝐞 𝐑𝐞𝐝𝐞𝐞𝐦' },
      { command: 'uprice',   description: '𝐒𝐞𝐭 𝐇𝐚𝐫𝐠𝐚 𝐏𝐚𝐤𝐞𝐭' },
      { command: 'setpg',    description: '𝐆𝐚𝐧𝐭𝐢 𝐏𝐚𝐲𝐦𝐞𝐧𝐭 𝐆𝐚𝐭𝐞𝐰𝐚𝐲' },
      { command: 'mtc',      description: '𝐀𝐤𝐭𝐢𝐟𝐤𝐚𝐧 𝐌𝐚𝐢𝐧𝐭𝐞𝐧𝐚𝐧𝐜𝐞' },
      { command: 'mt',       description: '𝐌𝐚𝐭𝐢𝐤𝐚𝐧 𝐌𝐚𝐢𝐧𝐭𝐞𝐧𝐚𝐧𝐜𝐞' },
      { command: 'status',    description: '𝐒𝐭𝐚𝐭𝐮𝐬 𝐒𝐌𝐓𝐏' },
      { command: 'reflink',   description: '𝐋𝐢𝐧𝐤 𝐑𝐞𝐟𝐞𝐫𝐚𝐥' },
      { command: 'dashboard', description: '𝐃𝐚𝐬𝐡𝐛𝐨𝐚𝐫𝐝 𝐒𝐭𝐚𝐭𝐢𝐬𝐭𝐢𝐤' },
      { command: 'history',   description: '𝐑𝐢𝐰𝐚𝐲𝐚𝐭 𝐓𝐫𝐚𝐧𝐬𝐚𝐤𝐬𝐢' },
      { command: 'order',     description: '𝐂𝐚𝐫𝐢 𝐎𝐫𝐝𝐞𝐫' },
      { command: 'profile',   description: '𝐏𝐫𝐨𝐟𝐢𝐥 𝐀𝐤𝐮𝐧' },
      { command: 'backup',    description: '𝐁𝐚𝐜𝐤𝐮𝐩 𝐃𝐚𝐭𝐚𝐛𝐚𝐬𝐞 𝐙𝐈𝐏' },
      { command: 'rdb',      description: '𝐑𝐞𝐬𝐞𝐭 𝐃𝐁 𝐔𝐬𝐞𝐫/𝐆𝐫𝐮𝐩' },
      { command: 'promo',    description: '𝐀𝐤𝐭𝐢𝐟𝐤𝐚𝐧 𝐏𝐫𝐨𝐦𝐨 𝐃𝐢𝐬𝐤𝐨𝐧' },
      { command: 'editmt',   description: '𝐄𝐝𝐢𝐭 𝐓𝐞𝐦𝐩𝐥𝐚𝐭𝐞 𝐅𝐢𝐱 𝐌𝐞𝐫𝐚𝐡' },
      { command: 'editmtotp', description: '𝐄𝐝𝐢𝐭 𝐓𝐞𝐦𝐩𝐥𝐚𝐭𝐞 𝐑𝐢𝐬𝐞𝐭 𝐎𝐓𝐏' },
    ], { scope: { type: 'chat', chat_id: OWNER_ID } });
    console.log('✅ Bot commands set');
  } catch (e) {
    console.log('⚠️ Gagal set commands:', e.message);
  }
}

export const UPDATE_BROADCAST_TEXT =
`<blockquote>🚀 <b>𝗨𝗣𝗗𝗔𝗧𝗘 𝗕𝗢𝗧 𝗩${BOT_VERSION}!</b>
▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
✨ <b>Fitur Baru & Update:</b>

💳 <b>SanPay Payment Gateway</b>
   Payment gateway baru SanPay (NeoPay) sudah tersedia!
   Owner bisa switch antara Pakasir dan SanPay lewat menu atau /setpg

📱 <b>Bawa Sender Sendiri (Free User)</b>
   User gratis sekarang bisa tambah Gmail sender sendiri!
   Cukup klik tombol BAWA SENDER SENDIRI di menu start!

🎛 <b>Tombol Start Baru</b>
   Tampilan start kini pakai keyboard button:
   ▸ VIP MENU : buka menu utama
   ▸ BAWA SENDER SENDIRI : kelola sender pribadi
   ▸ OWNER : info owner / panel admin

▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
⚡ Update by: ${BOT_CREATOR} | v${BOT_VERSION}
🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}</blockquote>`;

// Rotasi MT mingguan otomatis: 5 teks banding dari banding_mt.json diputar urutannya ke slot 1-5 tiap 7 hari.
const BANDING_FILE = path.resolve(process.cwd(), 'banding_mt.json');
const BANDING_ROT_FILE = path.join(DB_DIR, 'banding_rotation.json');
const BANDING_LANGS = ['id', 'en', 'es', 'pt', 'ar'];
const BANDING_LABELS = { id: '🇮🇩 Indonesia', en: '🇬🇧 English', es: '🇪🇸 Español', pt: '🇵🇹 Português', ar: '🇸🇦 العربية' };
function bandingBody(teks) {
  return teks.split('\n').filter(l => !/\[(perangkat|device|dispositivo|الجهاز)\]/.test(l)).join('\n')
    .replace(/\[(nomor|number|número|الرقم)\]/g, '{{nomor}}')
    .replace(/\[(negara|country|país|الدولة)\]/g, '{{negara}}')
    .replace(/\[(tanggal jam|date time|fecha hora|data hora|التاريخ والوقت)\]/g, '{{waktu}}');
}
function rotateBandingTemplates() {
  try {
    if (!fs.existsSync(BANDING_ROT_FILE)) { writeDb(BANDING_ROT_FILE, { lastAt: Date.now(), offset: 0 }); return; }
    const st = readDb(BANDING_ROT_FILE, { lastAt: 0, offset: 0 });
    if (Date.now() - (st.lastAt || 0) < 7 * 24 * 3600 * 1000) return;
    const src = JSON.parse(fs.readFileSync(BANDING_FILE, 'utf8'));
    const offset = ((st.offset || 0) + 1) % BANDING_LANGS.length;
    const db = tplLoad();
    db.fix = db.fix || {};
    BANDING_LANGS.forEach((_, i) => {
      const lang = BANDING_LANGS[(i + offset) % BANDING_LANGS.length];
      db.fix[String(i + 1)] = { label: BANDING_LABELS[lang], subject: src[lang].judul, body: bandingBody(src[lang].teks), updatedAt: Date.now(), updatedBy: 'auto' };
    });
    writeDb(TEMPLATES_FILE, db);
    writeDb(BANDING_ROT_FILE, { lastAt: Date.now(), offset });
    console.log(`🔄 MT banding diputar otomatis (offset ${offset})`);
  } catch (e) { console.error('[rotasi MT]', e?.message); }
}

async function startAll() {
  console.log(`🚀 Starting SCBIO Bot v${BOT_VERSION}...`);
  initAllDb();
  rotateBandingTemplates();
  setInterval(rotateBandingTemplates, 6 * 3600 * 1000);
  manualPay.startServices();
  warmRichImage(MANUALPAY.QRIS_IMAGE);
  startSavedPaymentChecker();
  try {
    const me = await bot.telegram.getMe();
    BOT_USERNAME = me.username || BOT_USERNAME_STATIC;
    console.log(`✅ Bot @${BOT_USERNAME} aktif`);
  } catch {}
  await setMyBotCommands();
  // Restore WA sessions dari disk (reconnect setelah restart)
  restoreWASessions().catch(e => console.error('[restore WA]', e?.message));
  try {
    const gw = getPaymentGateway();
    await sendRichTelegramMessage(OWNER_ID,
      `<blockquote>🤖 <b>BOT AKTIF ✅</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n📅 ${nowId()}\n📦 v${BOT_VERSION} by ${esc(BOT_CREATOR)}\n📧 SMTP: ${getSmtps().length}\n💳 Gateway: ${gwShortOf(gw)}\n🔗 @${BOT_USERNAME}\n\n📋 Ketik /infc untuk panduan command.</blockquote>`,
      { parse_mode: 'HTML' });
  } catch {}
  console.log(`👑 Owner: ${OWNER_ID} | 📢 Channel: ${CHANNEL_ID}`);
  bot.launch({ dropPendingUpdates: false }).catch(e => { console.error('❌ Gagal launch bot:', e?.message); process.exit(1); });
  console.log('📡 Polling Telegram dinyalakan');
}

startAll().catch(console.error);

function shutdown() {
  console.log('\n🛑 Shutdown...'); bot.stop();
  for (const [, p] of pendingPayments) { try { clearInterval(p.intervalId); } catch {} }
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
