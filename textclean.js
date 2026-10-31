// ========== PEMBERSIH TEKS ==========
// Mengurangi kesan teks "AI" di semua pesan yang keluar: emoji dekoratif, garis pemisah
// (▬▬▬ ═══ ───), bullet, dan panah. Dipakai di satu titik pengiriman (bukan di tiap string),
// jadi semua menu dan pesan ikut berubah tanpa mengedit ribuan teks satu per satu.
//
// Pengaturan opsional di config.js:
//   CLEAN_TEXT = false                  matikan pembersih (kembali ke tampilan lama)
//   CLEAN_KEEP_EMOJI = ['✅','❌','⚠️']  emoji yang tetap dipertahankan
// Bendera negara (🇮🇩 dst) selalu dipertahankan.

import * as CFG from './config.js';

const ENABLED = CFG.CLEAN_TEXT !== false;
const stripVS = (s) => s.replace(/\uFE0F/g, '');
const KEEP = new Set((Array.isArray(CFG.CLEAN_KEEP_EMOJI) ? CFG.CLEAN_KEEP_EMOJI : ['✅', '❌', '⚠️']).map(stripVS));

const PICTO = String.raw`\p{Extended_Pictographic}`;
const MOD = String.raw`(?:[\u{1F3FB}-\u{1F3FF}]|\uFE0F)*`;
// satu emoji (termasuk gabungan ZWJ dan skin tone) beserta satu spasi sesudahnya
const EMOJI_RE = new RegExp(`${PICTO}${MOD}(?:\\u200D${PICTO}${MOD})*([ \\t]?)`, 'gu');
const KEYCAP_RE = /([0-9#*])\uFE0F?\u20E3/gu;

function stripEmojiOutsideTags(s) {
  const parts = s.split(/(<[^>]*>)/);
  let custom = false; // isi <tg-emoji> adalah emoji kustom Telegram, jangan disentuh
  return parts.map((p) => {
    if (p.length > 1 && p.startsWith('<') && p.endsWith('>')) {
      if (/^<tg-emoji/i.test(p)) custom = true;
      else if (/^<\/tg-emoji/i.test(p)) custom = false;
      return p;
    }
    if (custom) return p;
    return p.replace(EMOJI_RE, (m, sp) => (KEEP.has(stripVS(m.slice(0, m.length - sp.length))) ? m : ''));
  }).join('');
}

export function cleanText(input) {
  if (!ENABLED || typeof input !== 'string' || !input) return input;
  let s = input;

  // garis pemisah satu baris penuh, dan deretan garis dekoratif di tengah baris
  s = s.replace(/(^|\n)[ \t]*[▬═━─―—]{3,}[ \t]*(?=\n|$)/g, '');
  s = s.replace(/(^|\n)[ \t]*[-=_]{6,}[ \t]*(?=\n|$)/g, '');
  s = s.replace(/[▬═━]{3,}/g, '');

  // 1️⃣ jadi 1.
  s = s.replace(KEYCAP_RE, (m, d) => (/\d/.test(d) ? `${d}.` : ''));

  s = stripEmojiOutsideTags(s);

  // bullet di awal baris dibuang, bullet di tengah baris jadi koma
  s = s.replace(/(^|\n)(?:[ \t]*[•·▪‣◦])+[ \t]*/g, '$1');
  s = s.replace(/[ \t]+[•·][ \t]+/g, ', ');
  // panah jadi titik dua
  s = s.replace(/[ \t]*(?:→|➜|⇒|➔)[ \t]*/g, ': ');

  s = s.replace(/[ \t]+(?=\n|$)/g, '').replace(/\n{3,}/g, '\n\n');
  return s.trim() ? s : input;
}

/** Untuk teks tombol: satu baris, dan kalau hasilnya kosong pakai teks asli. */
export function cleanLabel(input) {
  if (!ENABLED || typeof input !== 'string') return input;
  const c = cleanText(input).replace(/\s+/g, ' ').trim();
  return c || input;
}
