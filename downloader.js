// ========== DOWNLOADER (pakai library @coflyn/scrapr) ==========
//
// User kirim link (TikTok, Instagram, dll), bot mendeteksi platformnya, mencoba beberapa
// scraper berurutan sampai ada yang berhasil, lalu mengirim video / foto / audio ke Telegram.
//
// Cara masuk:
//   1. Tombol 📥 DOWNLOADER di menu utama, lalu kirim link
//   2. /dl <link>
//   3. Kirim link langsung ke bot (pesan yang isinya cuma link)
//
// Scraper yang butuh browser (savetik, fdown, snapinsta) sengaja tidak dipakai,
// karena butuh Chrome / Playwright di server.
//
// Pengaturan opsional di config.js: DOWNLOADER_ENABLED, DOWNLOADER_PREMIUM_ONLY,
// DOWNLOADER_FREE_DAILY, DOWNLOADER_MAX_CONCURRENT.

import crypto from 'crypto';
import axios from 'axios';
import * as CFG from './config.js';
import { cleanText } from './textclean.js';

const OPT = {
  enabled: CFG.DOWNLOADER_ENABLED ?? true,
  premiumOnly: CFG.DOWNLOADER_PREMIUM_ONLY ?? false,
  freeDaily: Number(CFG.DOWNLOADER_FREE_DAILY ?? 5),
  maxConcurrent: Number(CFG.DOWNLOADER_MAX_CONCURRENT ?? 3),
  maxBytes: 49 * 1024 * 1024,        // batas upload bot Telegram 50 MB
  maxImageBytes: 10 * 1024 * 1024,   // batas foto Telegram 10 MB
  maxImages: 30,
  scraperTimeoutMs: 60 * 1000,
  cacheTtlMs: 20 * 60 * 1000,
  waitTtlMs: 10 * 60 * 1000,
};

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// id = nama folder di scrapr (lib/<id>/<method>), chain = urutan scraper yang dicoba
const PLATFORMS = [
  { id: 'tiktok',     name: 'TikTok',      hosts: ['tiktok.com'],                              chain: ['tiktokio', 'snaptik', 'ssstik'] },
  { id: 'instagram',  name: 'Instagram',   hosts: ['instagram.com', 'instagr.am'],             chain: ['downreels', 'indown'] },
  { id: 'facebook',   name: 'Facebook',    hosts: ['facebook.com', 'fb.watch', 'fb.com'],      chain: ['snapsave'] },
  { id: 'twitter',    name: 'X / Twitter', hosts: ['twitter.com', 'x.com'],                    chain: ['tweeload', 'tvd'] },
  { id: 'youtube',    name: 'YouTube',     hosts: ['youtube.com', 'youtu.be'],                 chain: ['ytmp3'] },
  { id: 'spotify',    name: 'Spotify',     hosts: ['spotify.com'],                             chain: ['spotmate', 'spotidown'], audio: true },
  { id: 'pinterest',  name: 'Pinterest',   hosts: ['pinterest.com', 'pin.it'],                 chain: ['pindown'] },
  { id: 'threads',    name: 'Threads',     hosts: ['threads.net', 'threads.com'],              chain: ['threadster'] },
  { id: 'soundcloud', name: 'SoundCloud',  hosts: ['soundcloud.com'],                          chain: ['klickaud'], audio: true },
  { id: 'applemusic', name: 'Apple Music', hosts: ['music.apple.com'],                         chain: ['aplmate'], audio: true },
  { id: 'bilibili',   name: 'Bilibili',    hosts: ['bilibili.com', 'b23.tv', 'bilibili.tv'],   chain: ['snapwc'] },
  { id: 'douyin',     name: 'Douyin',      hosts: ['douyin.com', 'iesdouyin.com'],             chain: ['direct'] },
];

let D = null;
const waitState = new Map();   // uid -> waktu, user lagi diminta kirim link
const busyUsers = new Set();
const audioCache = new Map();  // id -> { uid, title, audio: [...], at }
let active = 0;

// ───────────────────────── util ─────────────────────────
export function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.;!?]+$/, '') : null;
}

export function detectPlatform(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
  return PLATFORMS.find(p => p.hosts.some(h => host === h || host.endsWith('.' + h))) || null;
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

function safeMediaUrl(u) {
  try {
    const x = new URL(String(u));
    if (!/^https?:$/.test(x.protocol)) return null;
    if (isPrivateHost(x.hostname)) return null;
    return x.href;
  } catch { return null; }
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(t));
}

function classify(item, resultType) {
  const t = String(item.type || '').toLowerCase();
  const url = String(item.url || '').toLowerCase().split('?')[0];
  if (/audio|mp3|m4a|music/.test(t) || /\.(mp3|m4a|aac|ogg|opus|wav)$/.test(url)) return 'audio';
  if (/image|photo|jpg|jpeg|png|webp/.test(t) || /\.(jpg|jpeg|png|webp)$/.test(url)) return 'image';
  if (/video|mp4|hd|sd/.test(t) || /\.(mp4|webm|mov|m4v)$/.test(url)) return 'video';
  const rt = String(resultType || '').toLowerCase();
  if (/audio|music/.test(rt)) return 'audio';
  if (/image|photo/.test(rt)) return 'image';
  return 'video';
}

function qualityScore(item) {
  const s = `${item.quality || ''} ${item.type || ''} ${item.label || ''}`.toLowerCase();
  if (/watermark|\bwm\b/.test(s)) return -1;
  const n = s.match(/(\d{3,4})\s*p?/);
  if (n) return parseInt(n[1], 10);
  if (/original|ultra|4k/.test(s)) return 2000;
  if (/hd|high/.test(s)) return 1000;
  if (/sd|low/.test(s)) return 300;
  return 500;
}

function normalizeItems(result) {
  const raw = Array.isArray(result?.downloads) ? result.downloads : [];
  const items = [];
  for (const d of raw) {
    const url = safeMediaUrl(d?.url || d?.link || d?.href);
    if (!url) continue;
    const base = { url, type: d.type, quality: d.quality, label: d.label || d.text };
    items.push({ ...base, kind: classify(base, result?.type), score: qualityScore(base) });
  }
  return items;
}

const rank = (items) => [...items].sort((a, b) => b.score - a.score);

// ───────────────────────── scrapr ─────────────────────────
let scraprPromise = null;
let scraprMissing = false; // true = paketnya belum terpasang di server (dependency opsional gagal di-install)
function loadScrapr() {
  if (!scraprPromise) {
    scraprPromise = import('@coflyn/scrapr')
      .then(m => m.default ?? m)
      .catch(e => {
        scraprMissing = e?.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find (package|module)/i.test(String(e?.message || ''));
        console.error(scraprMissing
          ? '[downloader] @coflyn/scrapr belum terpasang. Jalankan: npm install https://codeload.github.com/coflyn/scrapr/tar.gz/refs/heads/main'
          : `[downloader] gagal memuat @coflyn/scrapr: ${e?.message || e}`);
        return null;
      });
  }
  return scraprPromise;
}

async function getScraper(platform, method) {
  const root = await loadScrapr();
  const fn = root?.[platform]?.[method];
  if (typeof fn === 'function') return fn;
  // Cadangan: impor file scraper-nya langsung (kalau import utama gagal karena modul lain)
  try {
    const m = await import(`@coflyn/scrapr/lib/${platform}/${method}/index.js`);
    const f = m.scrape ?? m.default?.scrape ?? (typeof m.default === 'function' ? m.default : null);
    if (typeof f === 'function') return f;
  } catch {}
  return null;
}

async function resolveMedia(url, p) {
  let lastMsg = '';
  for (const method of p.chain) {
    const fn = await getScraper(p.id, method);
    if (!fn) { lastMsg = `scraper ${p.id}.${method} tidak tersedia`; continue; }
    try {
      const res = await withTimeout(Promise.resolve(fn(url)), OPT.scraperTimeoutMs);
      const items = normalizeItems(res?.result);
      if (res?.status !== false && items.length) return { ok: true, result: res.result, items, method };
      lastMsg = res?.message || 'tidak ada link download';
    } catch (e) {
      lastMsg = e?.message || String(e);
    }
    console.error(`[downloader] ${p.id}.${method} gagal: ${lastMsg}`);
  }
  return { ok: false, message: lastMsg };
}

// ───────────────────────── kuota ─────────────────────────
const usageKey = (uid) => `dl_${uid}_${D.getTodayKey()}`;
const unlimited = (uid) => D.isOwner(uid) || D.isPremium(uid);
const usedToday = (uid) => (D.readDb(D.DAILY_USAGE_FILE, {})[usageKey(uid)] || 0);

function addUsage(uid) {
  const all = D.readDb(D.DAILY_USAGE_FILE, {});
  const today = D.getTodayKey();
  all[usageKey(uid)] = (all[usageKey(uid)] || 0) + 1;
  for (const k of Object.keys(all)) if (k.startsWith('dl_') && !k.endsWith(today)) delete all[k];
  D.writeDb(D.DAILY_USAGE_FILE, all);
}

// ───────────────────────── kirim ke Telegram ─────────────────────────
async function fetchBuffer(url, maxBytes) {
  const res = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 90000,
    maxContentLength: maxBytes,
    maxBodyLength: maxBytes,
    maxRedirects: 5,
    headers: { 'User-Agent': UA },
  });
  const type = String(res.headers?.['content-type'] || '').toLowerCase();
  if (type.includes('text/html')) throw new Error('bukan file media');
  const buf = Buffer.from(res.data);
  if (!buf.length) throw new Error('file kosong');
  return buf;
}

const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const safeName = (s, ext) => `${String(s || 'media').replace(/[^\w\- ]+/g, '').trim().slice(0, 40) || 'media'}.${ext}`;

function captionOf(p, result) {
  const title = result?.title ? `<b>${D.esc(clip(result.title, 180))}</b>\n\n` : '';
  return cleanText(`${title}Sumber: ${D.esc(p.name)}`);
}

function linkKeyboard(items) {
  const rows = rank(items).slice(0, 3).map(i =>
    [D.btnUrl(`⬇️ Download ${i.quality || i.kind}`, i.url, 'primary')]);
  return { inline_keyboard: rows };
}

async function sendLinksFallback(chatId, items, text) {
  await D.bot.telegram.sendMessage(chatId, `<blockquote>${text}</blockquote>`, {
    parse_mode: 'HTML', reply_markup: linkKeyboard(items),
  });
}

async function sendAudioItem(chatId, p, result, item, extra = {}) {
  const buf = await fetchBuffer(item.url, OPT.maxBytes);
  await D.bot.telegram.sendAudio(chatId, { source: buf, filename: safeName(result?.title, 'mp3') }, {
    caption: captionOf(p, result), parse_mode: 'HTML',
    title: result?.title ? clip(result.title, 60) : undefined, ...extra,
  });
}

function cacheAudio(uid, title, audio) {
  const now = Date.now();
  for (const [k, v] of audioCache) if (now - v.at > OPT.cacheTtlMs) audioCache.delete(k);
  const id = crypto.randomBytes(4).toString('hex');
  audioCache.set(id, { uid, title, audio, at: now });
  return id;
}

/** Return true kalau ada media yang berhasil dikirim */
async function deliver(chatId, uid, p, r) {
  const { result, items } = r;
  const videos = rank(items.filter(i => i.kind === 'video'));
  const audios = rank(items.filter(i => i.kind === 'audio'));
  const images = items.filter(i => i.kind === 'image').slice(0, OPT.maxImages);
  const caption = captionOf(p, result);
  const audioBtn = (audios.length && (videos.length || images.length))
    ? { inline_keyboard: [[D.btn('🎵 Ambil Audio', `dlaud_${cacheAudio(uid, result?.title, audios)}`, 'primary')]] }
    : undefined;

  // 1) platform musik / hasil cuma audio
  if (!videos.length && !images.length && audios.length) {
    for (const a of audios.slice(0, 3)) {
      try { await sendAudioItem(chatId, p, result, a); return true; } catch (e) { console.error('[downloader] audio gagal:', e?.message); }
    }
    await sendLinksFallback(chatId, audios, '⚠️ Audionya gagal dikirim lewat Telegram. Download langsung lewat tombol di bawah.');
    return true;
  }

  // 2) video, dicoba dari kualitas tertinggi sampai ada yang muat di batas Telegram
  if (videos.length) {
    for (const v of videos.slice(0, 4)) {
      let buf;
      try { buf = await fetchBuffer(v.url, OPT.maxBytes); } catch (e) { console.error('[downloader] video skip:', e?.message); continue; }
      try {
        await D.bot.telegram.sendVideo(chatId, { source: buf, filename: safeName(result?.title, 'mp4') }, {
          caption, parse_mode: 'HTML', supports_streaming: true, reply_markup: audioBtn,
        });
        return true;
      } catch (e) {
        // format video ditolak Telegram: kirim sebagai file biasa
        try {
          await D.bot.telegram.sendDocument(chatId, { source: buf, filename: safeName(result?.title, 'mp4') }, { caption, parse_mode: 'HTML', reply_markup: audioBtn });
          return true;
        } catch (e2) { console.error('[downloader] kirim video gagal:', e2?.message); }
      }
    }
    await sendLinksFallback(chatId, videos, '⚠️ Videonya terlalu besar atau gagal dikirim lewat Telegram (maks 50 MB). Download langsung lewat tombol di bawah.');
    return true;
  }

  // 3) foto / slideshow
  if (images.length) {
    const bufs = [];
    for (const im of images) {
      try { bufs.push(await fetchBuffer(im.url, OPT.maxImageBytes)); } catch (e) { console.error('[downloader] foto skip:', e?.message); }
    }
    if (!bufs.length) {
      await sendLinksFallback(chatId, images, '⚠️ Fotonya gagal dikirim lewat Telegram. Download langsung lewat tombol di bawah.');
      return true;
    }
    if (bufs.length === 1) {
      await D.bot.telegram.sendPhoto(chatId, { source: bufs[0] }, { caption, parse_mode: 'HTML', reply_markup: audioBtn });
      return true;
    }
    for (let i = 0; i < bufs.length; i += 10) {
      const group = bufs.slice(i, i + 10).map((b, j) => ({
        type: 'photo', media: { source: b },
        ...(i === 0 && j === 0 ? { caption, parse_mode: 'HTML' } : {}),
      }));
      await D.bot.telegram.sendMediaGroup(chatId, group);
    }
    if (audioBtn) {
      await D.bot.telegram.sendMessage(chatId, '<blockquote>🎵 Mau ambil audionya juga?</blockquote>', { parse_mode: 'HTML', reply_markup: audioBtn });
    }
    return true;
  }
  return false;
}

// ───────────────────────── proses link ─────────────────────────
function helpText(uid) {
  const names = PLATFORMS.map(p => p.name).join(', ');
  const quota = unlimited(uid) ? 'Unlimited (Premium)' : `${Math.max(0, OPT.freeDaily - usedToday(uid))} dari ${OPT.freeDaily} tersisa hari ini`;
  return `<blockquote>📥 <b>DOWNLOADER</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
    `Kirim link, bot ambilin media dengan kualitas terbaik yang tersedia.\n\n` +
    `🌐 <b>Didukung:</b>\n${D.esc(names)}\n\n` +
    `📌 <b>Cara pakai:</b>\nKirim linknya langsung ke chat ini, atau ketik /dl link\n\n` +
    `🎟 <b>Kuota:</b> ${quota}</blockquote>`;
}

const buyKeyboard = () => ({ inline_keyboard: [[D.btn('💰 BUY PREM', 'menu_buyprem', 'success')]] });

async function processLink(chatId, from, url, p) {
  const uid = from.id;
  if (!OPT.enabled) {
    return D.bot.telegram.sendMessage(chatId, '<blockquote>⚠️ Fitur downloader lagi dimatikan.</blockquote>', { parse_mode: 'HTML' });
  }
  if (OPT.premiumOnly && !unlimited(uid)) {
    return D.bot.telegram.sendMessage(chatId,
      `<blockquote>🔒 <b>KHUSUS PREMIUM</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nDownloader cuma bisa dipakai user premium.</blockquote>`,
      { parse_mode: 'HTML', reply_markup: buyKeyboard() });
  }
  if (!unlimited(uid) && usedToday(uid) >= OPT.freeDaily) {
    return D.bot.telegram.sendMessage(chatId,
      `<blockquote>🎟 <b>KUOTA HABIS</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nJatah gratis ${OPT.freeDaily} download per hari sudah dipakai semua.\nCoba lagi besok, atau beli premium biar unlimited.</blockquote>`,
      { parse_mode: 'HTML', reply_markup: buyKeyboard() });
  }
  if (busyUsers.has(uid)) {
    return D.bot.telegram.sendMessage(chatId, '<blockquote>⏳ Masih ada proses yang jalan, tunggu sampai selesai ya.</blockquote>', { parse_mode: 'HTML' });
  }
  if (active >= OPT.maxConcurrent) {
    return D.bot.telegram.sendMessage(chatId, '<blockquote>⏳ Lagi rame, coba lagi sebentar lagi ya.</blockquote>', { parse_mode: 'HTML' });
  }

  if (!(await loadScrapr()) && scraprMissing) {
    return D.bot.telegram.sendMessage(chatId, '<blockquote>Fitur downloader belum aktif di server ini. Hubungi admin.</blockquote>', { parse_mode: 'HTML' });
  }

  busyUsers.add(uid);
  active++;
  let waitMsg = null;
  try {
    waitMsg = await D.bot.telegram.sendMessage(chatId, `<blockquote>⏳ Lagi ambil media dari ${D.esc(p.name)}...</blockquote>`, { parse_mode: 'HTML' });
    const r = await resolveMedia(url, p);
    if (!r.ok) {
      await D.bot.telegram.sendMessage(chatId,
        `<blockquote>❌ <b>GAGAL AMBIL MEDIA</b>\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\nKemungkinan link private, sudah dihapus, atau layanan sumber lagi bermasalah.\nCoba lagi nanti atau kirim link lain.</blockquote>`,
        { parse_mode: 'HTML' });
      return;
    }
    const ok = await deliver(chatId, uid, p, r);
    if (ok && !unlimited(uid)) addUsage(uid);
  } catch (e) {
    console.error('[downloader] error:', e?.message || e);
    try {
      await D.bot.telegram.sendMessage(chatId, '<blockquote>❌ Terjadi error saat memproses link. Coba lagi ya.</blockquote>', { parse_mode: 'HTML' });
    } catch {}
  } finally {
    if (waitMsg) { try { await D.bot.telegram.deleteMessage(chatId, waitMsg.message_id); } catch {} }
    busyUsers.delete(uid);
    active--;
  }
}

const unsupportedText = () =>
  `<blockquote>❌ Link ini belum didukung.\n\nYang didukung: ${D.esc(PLATFORMS.map(p => p.name).join(', '))}</blockquote>`;

// ───────────────────────── init ─────────────────────────
export function initDownloader(deps) {
  D = deps;
  const { bot } = D;

  const isWaiting = (uid) => {
    const t = waitState.get(uid);
    if (!t) return false;
    if (Date.now() - t > OPT.waitTtlMs) { waitState.delete(uid); return false; }
    return true;
  };

  bot.action('menu_dl', async (ctx) => {
    await D.safeAnswer(ctx);
    waitState.set(ctx.from.id, Date.now());
    await D.editMenu(ctx, helpText(ctx.from.id), { reply_markup: { inline_keyboard: [[D.btn('« Kembali', 'menu_main', 'danger')]] } });
  });

  bot.command(['dl', 'download'], async (ctx) => {
    const arg = ctx.message.text.replace(/^\/\w+(@\w+)?/, '').trim();
    const url = extractUrl(arg);
    if (!url) {
      waitState.set(ctx.from.id, Date.now());
      return ctx.reply(helpText(ctx.from.id), { parse_mode: 'HTML' });
    }
    const p = detectPlatform(url);
    if (!p) return ctx.reply(unsupportedText(), { parse_mode: 'HTML' });
    waitState.delete(ctx.from.id);
    processLink(ctx.chat.id, ctx.from, url, p).catch(e => console.error('[downloader]', e?.message));
  });

  // Link yang dikirim langsung (didaftarkan paling akhir, jadi state fitur lain diproses duluan)
  bot.on('text', async (ctx, next) => {
    const text = (ctx.message.text || '').trim();
    if (!text || text.startsWith('/')) return next();
    const url = extractUrl(text);
    const waiting = isWaiting(ctx.from.id);
    if (!url) {
      if (waiting) return ctx.reply('<blockquote>❌ Itu bukan link. Kirim link videonya ya.</blockquote>', { parse_mode: 'HTML' });
      return next();
    }
    const p = detectPlatform(url);
    const bareLink = text === url;
    if (!p) {
      if (waiting) return ctx.reply(unsupportedText(), { parse_mode: 'HTML' });
      return next();
    }
    if (!waiting && !bareLink) return next();
    waitState.delete(ctx.from.id);
    processLink(ctx.chat.id, ctx.from, url, p).catch(e => console.error('[downloader]', e?.message));
  });

  bot.action(/^dlaud_([a-f0-9]{8})$/, async (ctx) => {
    await D.safeAnswer(ctx);
    const entry = audioCache.get(ctx.match[1]);
    if (!entry || Date.now() - entry.at > OPT.cacheTtlMs) {
      try { await ctx.answerCbQuery('Tombol ini sudah kadaluarsa, kirim ulang linknya ya.', { show_alert: true }); } catch {}
      return;
    }
    if (entry.uid !== ctx.from.id) {
      try { await ctx.answerCbQuery('Ini bukan downloadanmu.', { show_alert: true }); } catch {}
      return;
    }
    audioCache.delete(ctx.match[1]);
    const chatId = ctx.chat.id;
    (async () => {
      for (const a of entry.audio.slice(0, 3)) {
        try { await sendAudioItem(chatId, { name: 'Audio' }, { title: entry.title }, a); return; } catch (e) { console.error('[downloader] audio gagal:', e?.message); }
      }
      await sendLinksFallback(chatId, entry.audio, '⚠️ Audionya gagal dikirim lewat Telegram. Download langsung lewat tombol di bawah.');
    })().catch(() => {});
  });

  return { PLATFORMS };
}
