// ========== KONFIGURASI BOT ==========

const TELEGRAM_BOT_TOKEN = '8961828568:AAEJBPDOX_GV9snRldNhJ1MrG5VV6j6r4pY';
const OWNER_ID = 8709869460;
const BOT_USERNAME_STATIC = 'FixRedSupbot';

// Channel wajib join (channel utama)
const CHANNEL_ID = -1004289153339; 
const CHANNEL_LINK = 'https://t.me/susupnew';

// Channel tambahan wajib join
const CHANNEL_2_ID = -1003969809717; 
const CHANNEL_2_LINK = 'https://t.me/notiffixred';

const BOT_CREATOR = 'Susup Nina';
const BOT_VERSION = '4';
const BOT_TYPE = 'Java Script';

const MAX_RECONNECT_ATTEMPTS = 10;

// Pakasir Payment Gateway
const PAKASIR_API_KEY = 'EpdEe2BUqNf46fIFcpFP8YDirwnH5WCi';
const PAKASIR_SLUG = 'fix-merah-susup';
const PAKASIR_BASE = 'https://app.pakasir.com'

// SanPay (NeoPay) Payment Gateway
const SANPAY_API_KEY  = 'sk_live_0cb552ca3814e2361cfa6b19aad1aced8c11a8e783739a02';
const SANPAY_BASE     = 'https://pay.sanpay.id';

// Hoose QRIS Gateway (qris.hoose.id) : isi API key toko dari dashboard Hoose.
// Bisa lewat environment variable HOOSE_API_KEY, atau tulis langsung di antara tanda kutip kosong ini.
const HOOSE_API_KEY = process.env.HOOSE_API_KEY || 'qk_kqpK_gQQaa-B0Q00pTfuECV46dUrax4G';
const HOOSE_BASE    = 'https://qris.hoose.id';

// Fix-merah email config
const FIX_TARGET_EMAIL = 'support@support.whatsapp.com';

// Referral: 1 referral = 3x fix merah
const REFERRAL_FIX_CREDITS = 3;

// Reward defaults
const DEFAULT_REWARD_RATE  = 10;    // persen dari nominal beli premium
const DEFAULT_MIN_WD       = 10000; // minimal WD dalam rupiah

// Bawa Sender daily limit (free user)
const SENDER_DAILY_LIMIT = 50;

// FREE PLUS price
const FREE_PLUS_PRICE = 2300;

// Contact admin links
const CONTACT_ADMIN_1 = 'http://t.me/susuppya';
const CONTACT_ADMIN_2 = 'https://t.me/RIZY1945';

// Pricing default (hanya Fix Merah)
const DEFAULT_PRICING = {
  fix_1:    { hours: 24,     days: 1,  amount: 1000,  label: 'Fix Merah 1 Hari',   kind: 'fix' },
  fix_5:    { hours: 120,    days: 5,  amount: 4000,  label: 'Fix Merah 5 Hari',   kind: 'fix' },
  fix_15:   { hours: 360,    days: 15, amount: 8000,  label: 'Fix Merah 15 Hari',  kind: 'fix' },
  fix_28:   { hours: 672,    days: 28, amount: 10000, label: 'Fix Merah 28 Hari',  kind: 'fix' },
  fix_perm: { hours: null,   days: null, amount: 15300, label: 'Akses Permanen', kind: 'fix', permanent: true },
  free_plus: { hours: null, days: null, amount: FREE_PLUS_PRICE, label: 'FREE PLUS (Sender Bebas)', kind: 'fix', permanent: true },
};

// ===== FILE DB =====
const DB_DIR            = 'database';
const PREMIUM_FILE      = 'database/premium.json';
const ADMIN_FILE        = 'database/admin.json';
const OWNERS_FILE       = 'database/owner.json';
const SMTP_FILE         = 'database/smtp.json';
const SMTP_STATS_FILE   = 'database/smtp_stats.json';
const USERS_FILE        = 'database/users.json';
const PRICING_FILE      = 'database/pric.json';
const HISTORY_DB        = 'database/history.json';
const SETTINGS_DB       = 'database/settings.json';
const REFERRAL_FILE     = 'database/referral.json';
const ORDERS_FILE       = 'database/orders.json';
const WD_FILE           = 'database/wd.json';
const BAN_FILE          = 'database/ban.json';
const REDEEM_FILE       = 'database/redeem.json';
const MAINTENANCE_FILE  = 'database/maintenance.json';
const BOT_CHATS_FILE    = 'database/bot_chats.json';
const DAILY_USAGE_FILE  = 'database/daily_usage.json';
const PROMO_FILE        = 'database/promo.json';

// Reaction emojis pada /fix
const FIX_REACTIONS = ['🔥', '⚡', '❤', '👍', '🎉'];

const START_IMAGE_URL = 'https://ibb.co.com/1JzHx40K';
const VIP_IMAGE_URL   = 'https://ibb.co.com/1JzHx40K';
const DEVELOPER_URL   = 'https://t.me/susuppya';

// ===== MANUAL PAYMENT (QRIS pribadi + bukti TF, ACC lewat WhatsApp) =====
// Nomor bot WA yang mengirim permintaan ACC ke owner. Pairing: ketik /paywa di Telegram (owner).
const MANUALPAY_BOT_NUMBER = '6285711470387'; // Jepang +81 70-9517-7778 (tulis dengan kode negara)
// Nomor WA owner yang menerima bukti transfer & menekan ACC / TOLAK (boleh lebih dari satu)
const MANUALPAY_OWNER_NUMBERS = ['6285220594354'];
// Library WhatsApp khusus socket pembayaran. Kosongkan untuk pakai bawaan ("baileys-pay", sama seperti RimuruMD).
const MANUALPAY_BAILEYS_MODULE = '';
// true = bot menghapus sesi enkripsi otomatis kalau pesan owner gagal dibaca. Disarankan false, pakai /paywa fixsession kalau perlu.
const MANUALPAY_AUTOHEAL = false;

// ===== DOWNLOADER (TikTok, Instagram, YouTube, dll) =====
const DOWNLOADER_ENABLED = true;
const DOWNLOADER_PREMIUM_ONLY = false; // true = hanya user premium yang bisa pakai
const DOWNLOADER_FREE_DAILY = 5;       // jatah download gratis per hari untuk user non premium
const DOWNLOADER_MAX_CONCURRENT = 3;   // maksimal proses download yang jalan bersamaan

// ===== PEMBERSIH TEKS (kurangi emoji, garis pemisah, bullet, panah di semua pesan) =====
const CLEAN_TEXT = true;                       // false = kembali ke tampilan lama
const CLEAN_KEEP_EMOJI = ['✅', '❌', '⚠️'];     // emoji yang tetap dipertahankan (bendera negara selalu dipertahankan)

// ===== RICH MESSAGE =====
const RICH_EDIT_IN_PLACE = true;   // edit pesan rich di tempat (tanpa kirim pesan baru lalu hapus yang lama). false = cara lama
const RICH_DYNAMIC_NATIVE = true;  // gambar per-order (QR pembayaran, struk) dikirim sebagai foto biasa, tanpa upload catbox. false = lewat catbox

// ===== CHANNEL / GRUP KE-3 (opsional) =====
// Kosongkan (0 dan '') kalau tidak dipakai. Bot harus jadi admin di channel/grup itu supaya bisa cek join.
const CHANNEL_3_ID = 0;        // contoh: -1001234567890
const CHANNEL_3_LINK = '';     // contoh: 'https://t.me/namachannel'
const CHANNEL_3_LABEL = 'Join Channel 3';

// ===== QRIS PEMBAYARAN MANUAL =====
// Gambar QRIS yang dikirim ke buyer. Isi dengan path file (relatif ke folder bot) atau link gambar https.
// Cara tercepat ganti QRIS: owner kirim gambar QRIS ke bot dengan caption /setqris (disarankan kirim sebagai File).
const MANUALPAY_QRIS_IMAGE = 'assets/qris.jpg';

// ===== FORWARD BUKTI TF SETELAH ACC =====
// Setelah order di-ACC, foto bukti TF buyer otomatis diteruskan lewat WA pembayaran ke tujuan di bawah.
// Kosong dan false = fitur mati. Tujuan boleh ID atau link:
//   grup    : '120363xxxxxxxxxx@g.us'  atau  'https://chat.whatsapp.com/KODE'  (lewat link, bot otomatis join)
//   saluran : '120363xxxxxxxxxx@newsletter'  atau  'https://whatsapp.com/channel/KODE'  (bot harus jadi admin saluran)
//   nomor   : '6281234567890'
// Cek tujuan dari Telegram: /paywa forward   Tes kirim: /paywa fwtes
const MANUALPAY_FORWARD_TARGETS = ['120363431915758250@newsletter'];
const MANUALPAY_FORWARD_STATUS = true;   // true = posting juga ke Status WhatsApp bot
const MANUALPAY_STATUS_VIEWERS = [];      // nomor yang bisa lihat Status, contoh ['6281234567890'] (owner otomatis ikut)
// Hiasan teks (caption yang ikut bukti TF). Nama buyer di caption disamarkan otomatis.
const MANUALPAY_FORWARD_STYLE = 1;        // 1 = bingkai kotak, 2 = simpel dengan hiasan, 3 = polos
const MANUALPAY_FORWARD_CAPTION = '';     // isi sendiri kalau mau. Bisa pakai: {produk} {durasi} {nominal} {order} {buyer} {tanggal} {jam} {brand}
const MANUALPAY_FORWARD_BRAND = 'FIX RED SZUP';

// ===== BRAND DAN KODE PAIRING =====
// BOT_BRAND dipakai di sapaan /start dan kartu struk. Kosong = netral.
const BOT_BRAND = 'DZKU';
// Kode pairing WhatsApp custom untuk sender (8 karakter, huruf besar atau angka). Kosong = kode acak dari WhatsApp.
const WA_PAIRING_CODE = 'SUSUPPYA';

export {
  BOT_BRAND, WA_PAIRING_CODE,
  MANUALPAY_FORWARD_TARGETS, MANUALPAY_FORWARD_STATUS, MANUALPAY_STATUS_VIEWERS,
  MANUALPAY_FORWARD_STYLE, MANUALPAY_FORWARD_CAPTION, MANUALPAY_FORWARD_BRAND,
  CHANNEL_3_ID, CHANNEL_3_LINK, CHANNEL_3_LABEL, MANUALPAY_QRIS_IMAGE,
  RICH_EDIT_IN_PLACE, RICH_DYNAMIC_NATIVE,
  CLEAN_TEXT, CLEAN_KEEP_EMOJI,
  DOWNLOADER_ENABLED, DOWNLOADER_PREMIUM_ONLY, DOWNLOADER_FREE_DAILY, DOWNLOADER_MAX_CONCURRENT,
  MANUALPAY_BOT_NUMBER, MANUALPAY_OWNER_NUMBERS, MANUALPAY_BAILEYS_MODULE, MANUALPAY_AUTOHEAL,
  TELEGRAM_BOT_TOKEN, OWNER_ID, BOT_USERNAME_STATIC,
  CHANNEL_ID, CHANNEL_LINK,
  CHANNEL_2_ID, CHANNEL_2_LINK,
  BOT_CREATOR, BOT_VERSION, BOT_TYPE,
  MAX_RECONNECT_ATTEMPTS,
  PAKASIR_API_KEY, PAKASIR_SLUG,
  PAKASIR_BASE,
  SANPAY_API_KEY, SANPAY_BASE,
  HOOSE_API_KEY, HOOSE_BASE,
  FIX_TARGET_EMAIL,
  REFERRAL_FIX_CREDITS,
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
};
