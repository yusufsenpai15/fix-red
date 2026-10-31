# Fix Red update

Tambahan utama:
- `/editmt` owner-only untuk mengubah template email Fix Merah tanpa edit source.
- Placeholder `${nomor}` opsional; saat /fix dijalankan akan diganti otomatis dengan nomor target.
- `database/monitor.json` menyimpan template + snapshot runtime Fix. Jangan taruh token/password bot di file ini.
- Setelah template disimpan, bot menjadwalkan restart. Di PM2/Pterodactyl restart mengikuti supervisor; di proses biasa bot mencoba menjalankan instance pengganti.

Contoh:

```text
/editmt Teks saya untuk nomor ${nomor}
```

Atau:

```text
/editmt
```
kemudian kirim template sebagai pesan berikutnya.

Catatan: gunakan hanya untuk pengajuan dukungan yang sah untuk akun/nomor yang memang menjadi tanggung jawab kamu, dan hindari pengiriman massal yang melanggar kebijakan layanan.
