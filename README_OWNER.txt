PAKET OWNER (data lu tetap di config.js)

Isi: kode lengkap + config.js berisi data lu + assets/qris.jpg.
TIDAK termasuk: database/, sessions/, node_modules (data live lu di server tidak tersentuh).

PENTING
- Kalau config.js di server lu sudah beda (misal CHANNEL_3 sudah diisi), jangan ditimpa. Cukup timpa file kode.
- Pengaturan baru di config.js: BOT_BRAND dan WA_PAIRING_CODE (nilai lu sudah diisi), MANUALPAY_FORWARD_* (bawaan mati).
- Setelah timpa: npm install --no-audit --no-fund, lalu restart.

BARU DI PAKET INI
- /start langsung menampilkan menu VIP lengkap dengan statistik (user, premium, transaksi), tanpa perlu klik dulu.
- Forward bukti TF ke grup/saluran/Status setelah ACC, dengan caption berhias (3 gaya, bisa diganti sendiri).
- Kode pairing, brand sapaan, dan brand kartu struk diambil dari config.js (tidak lagi hardcode di kode).
- Pengaman untuk config kosong (dipakai paket buyer).
