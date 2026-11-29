# SCBIO Bot (fix panel)

- Bot Telegram "SCBIO Bot" (scbio-bot v3.48.0, `"type": "module"`), username @FixRedSupbot. Tidak memakai HTTP.
- Entry: `index.js` di root (sekitar 6950 baris). Startup: `npm install` jika ada package.json, lalu `node index.js`.
- Port: 10013 (PORT dan SERVER_PORT). Image: ghcr.io/parkervcp/yolks:nodejs_20.
- Dependensi utama: telegraf, @whiskeysockets/baileys (alias @sakataa/baileys), axios, jimp, sharp, imapflow, nodemailer, pino, qrcode, archiver.
- File lain di root: `manualpay.js` (pembayaran manual QRIS, WA pembayaran), `config.js`, `settings.js`, `ai.js`, `downloader.js`, `BACA_DULU.txt`, `UPDATE_NOTES.md`, `banding_mt.json` (5 teks banding: id, en, es, pt, ar; placeholder [nomor], [negara], [perangkat], [tanggal jam]). Belum disambung ke logika bot.
- Folder: `assets/`, `database/`, `sessions/`, `node_modules/`, `.npm/`.
- Fungsi penting di index.js: `startAll()` (inisialisasi, lalu `bot.launch({ dropPendingUpdates: false })` tanpa await di akhir), `shutdown()`, `sendRichPhoto()` dan upload catbox.moe (sekitar baris 850–873), `bot.catch` (sekitar baris 6809).
- Sudah diperbaiki: `await bot.launch()` dulu memblokir inisialisasi. Checker pembayaran, restore sesi WA, dan notifikasi "BOT AKTIF" sekarang jalan.
- Masalah yang belum terbukti hilang: `Promise timed out after 90000 ms` (bot.catch) dan `[RICH PHOTO] upload err` ke catbox.moe (timeout sementara). Pantau log.
- WA pembayaran +817095177778 belum dipairing (owner pakai `/paywa` di Telegram). Sesi di `useMultiFileAuthState("auth")`. Jangan hapus folder sesi kecuali pengguna minta pairing ulang.
- Jadwal #43: restart mingguan Minggu 04:00 WIB (hanya saat online).
- Repo GitHub: yusufsenpai15/fix-red branch main, AI auto backup aktif.
- Aturan kerja: restart setelah update kode. Jangan ubah startup command untuk file utama, pakai set_startup_variables.
