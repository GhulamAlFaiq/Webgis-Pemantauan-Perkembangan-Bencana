# WebGIS Pemantauan Bencana Jawa Tengah

Aplikasi statis (Leaflet + Vanilla JS) dengan Supabase untuk akun dan laporan warga.

## Setup Supabase

Lakukan berurutan:

1. **Authentication > Sign In / Providers**: aktifkan Email. Biarkan *Confirm email* aktif. Set minimal panjang password 8.
2. **Authentication > URL Configuration**: isi *Site URL* dengan alamat aplikasi, dan tambahkan ke *Redirect URLs* (termasuk alamat lokal, misalnya `http://localhost:5500/**`).
3. **SQL Editor**: jalankan seluruh isi [`supabase/schema.sql`](supabase/schema.sql).
4. Daftar lewat aplikasi, konfirmasi email, lalu jadikan akunmu admin dengan query di bagian bawah `schema.sql`.

Pengirim email bawaan Supabase sangat dibatasi. Untuk pengguna asli, pasang custom SMTP di pengaturan Authentication.

## Menjalankan lokal

Buka lewat server lokal (bukan `file://`), agar link dari email bisa kembali ke aplikasi:

```
python -m http.server 5500
```
