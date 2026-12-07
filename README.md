# WebGIS Pemantauan Perkembangan Bencana

Aplikasi WebGIS statis untuk memantau perkembangan kejadian bencana di Indonesia: titik bencana dari
PetaBencana.id, gempa dirasakan dari BMKG, fasilitas kesehatan terdekat dari OpenStreetMap, serta
laporan warga yang dimoderasi admin.

Tanpa build tool dan tanpa npm. Semua berjalan dari berkas statis + Supabase sebagai backend.

## Fitur

- **Peta interaktif** (Leaflet 1.9.4) dengan basemap Esri World Street Map dan pengelompokan marker.
- **Layer bencana**: banjir, angin kencang, longsor, gempa PetaBencana, dan jenis lainnya.
  Jenis tanpa checkbox sendiri (kebakaran, kabut asap, gunung berapi) dikendalikan checkbox **Jenis Lainnya**.
- **Gempa dirasakan BMKG** dari data TEWS.
- **Faskes Terdekat** — rumah sakit/klinik dari OSM (Overpass API) di sekitar titik bencana,
  dengan buffer bertahap 5/8/10/15 km. Ini **bukan** titik evakuasi resmi.
- **Laporan warga** dengan foto, opsi kirim sebagai anonim, dan moderasi admin (setujui/tolak).
  Laporan yang disetujui tayang 24 jam sejak disetujui.
- **Login hanya dengan Google** (Supabase Auth). Pengunjung tanpa login tetap bisa melihat peta dan data publik.
- **Panel moderasi** untuk menyetujui laporan dan mengubah peran pengguna.
- **Statistik ringkas** dan **ekspor GeoJSON** laporan warga.

## Sumber data

| Data | Sumber | Cakupan |
| --- | --- | --- |
| Bencana (banjir, angin, longsor, gempa) | `data.petabencana.id` | Indonesia |
| Gempa dirasakan | `data.bmkg.go.id` (TEWS) | Indonesia |
| Fasilitas kesehatan | Overpass API (OpenStreetMap) | Sekitar titik bencana |
| Cuaca klik peta | `api.open-meteo.com` | Titik yang diklik |
| Laporan warga | Supabase (Postgres) | Indonesia |
| Basemap | Esri World Street Map | Global |

## Setup Supabase

1. Buat project Supabase, lalu jalankan `supabase/migration.sql` di **SQL Editor**.
   Skrip ini idempotent: aman dijalankan berulang.
2. Aktifkan **Authentication > Providers > Google** dan isi Client ID serta Client Secret dari
   Google Cloud Console. Matikan provider lain (Email, Anonymous).
3. **Authentication > URL Configuration**: isi Site URL dan Redirect URL dengan alamat aplikasi
   (mis. `http://localhost:5500/**` untuk pengujian lokal).
4. Login sekali dengan akun Google, lalu jadikan admin dengan SQL berikut:

   ```sql
   update public.profiles
      set role = 'admin'
    where id = (select id from auth.users where email = 'email-kamu@gmail.com');
   ```

5. Isi URL dan publishable key project di `config.js`.

## Menjalankan lokal

Aplikasi harus dibuka lewat HTTP (bukan `file://`) karena OAuth dan `crypto.subtle`.

```bash
python -m http.server 5500
```

Lalu buka <http://localhost:5500>.

## Deploy statis

Semua berkas (`index.html`, `*.js`, `style.css`, `config.js`) bisa diunggah apa adanya ke
GitHub Pages, Netlify, Vercel, atau hosting statis lain. Setelah domain final diketahui:

- tambahkan domain itu ke **Site URL** dan **Redirect URLs** di Supabase, dan
- tambahkan origin-nya ke **Authorized JavaScript origins** di Google Cloud Console.

## Struktur berkas

| Berkas | Isi |
| --- | --- |
| `index.html` | Kerangka halaman: bilah judul, peta, panel kontrol, dan semua modal |
| `style.css` | Tampilan: warna, tata letak, tombol, dan penyesuaian layar kecil |
| `config.js` | Satu client Supabase (`window.sb`) |
| `map.js` | Peta, filter layer terpadu, pembaruan berkala, kontrol lokasi |
| `api.js` | Pengambilan data PetaBencana, BMKG, Overpass, dan pencarian faskes |
| `report.js` | Pelaporan warga: formulir, kompresi foto, unggah, penyelesaian laporan |
| `auth.js` | Login Google, pembacaan peran, dan tampilan akun |
| `admin.js` | Panel moderasi dan pengelolaan peran pengguna |
| `stats.js` | Statistik ringkas dan ekspor GeoJSON |
| `supabase/migration.sql` | Struktur basis data, RLS, fungsi, dan trigger |

## Keamanan

- Hak akses ditegakkan **Row Level Security** di Supabase, bukan di client.
- Peran (`user`/`admin`) disimpan di tabel `profiles`, tidak di `user_metadata`.
- Hanya admin yang bisa menyetujui laporan dan mengubah peran.
- Upload foto dibatasi 4 MB, hanya `image/jpeg`, `image/png`, `image/webp`, dan hanya ke folder `<uid>/`.
- Semua data dari server di-escape sebelum masuk HTML.
- Content-Security-Policy ketat dipasang di `index.html`; tidak ada handler event inline.

## Batasan

- Cakupan wilayah memakai **bbox Indonesia** hanya untuk membuang koordinat yang jelas di luar
  wilayah; tidak ada penyaringan per provinsi.
- Data PetaBencana mencakup seluruh Indonesia, sehingga pada tingkat perbesaran rendah marker
  bisa sangat padat. Gunakan filter layer atau perbesar peta.
- Data gempa BMKG mengikuti daftar gempa dirasakan yang dipublikasikan TEWS.
- Faskes berasal dari OpenStreetMap dan bisa tidak lengkap atau usang; bukan titik evakuasi resmi.
- PetaBencana dan Overpass adalah layanan publik yang bisa lambat atau membatasi permintaan.
  Data terakhir disimpan di `localStorage` dan dipakai saat jaringan gagal.
- TTL laporan 24 jam sejak disetujui; tidak ada notifikasi otomatis ke pelapor.
