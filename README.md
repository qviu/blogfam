# BlogFam — situs agregator blog anggota (tanpa WordPress)

Situs statis yang mengumpulkan tulisan terbaru dari blog para anggota lewat RSS/Atom, lalu menampilkannya di satu halaman. Dibangun ulang **setiap jam** oleh GitHub Actions dan diterbitkan ke **GitHub Pages**. Tidak ada database, tidak ada WordPress, tidak ada server.

## Isi situs

| Halaman | Isi |
|---|---|
| `/` | Tulisan terbaru semua anggota (24 per halaman, ada `/halaman/2/` dst.), kotak pencarian, sidebar "Baru menulis" |
| `/anggota/` | Direktori anggota, diurutkan dari yang terakhir menulis, bisa dicari |
| `/anggota/nama-anggota/` | Profil dan tulisan satu anggota |
| `/tentang/`, `/gabung/` | Halaman statis dari folder `content/` |
| `/feed.xml` | RSS gabungan 50 tulisan terbaru |
| `/posts.json` | Data semua tulisan (untuk pencarian) |

Setiap kartu tulisan menautkan langsung ke blog asli penulis.

## Menambah anggota

Edit `anggota.json`:

```json
{
  "nama": "Siti Rahmawati",
  "blog": "Dapur dan Cerita",
  "url": "https://dapurcerita.blogspot.com/",
  "feed": "https://dapurcerita.blogspot.com/feeds/posts/default",
  "avatar": "",
  "bio": "Ibu dua anak yang suka memasak."
}
```

Hanya `nama` dan `feed` yang wajib. Jika `avatar` kosong, dipakai logo dari feed atau inisial nama. Commit perubahan, dan situs langsung dibangun ulang.

Alamat feed yang umum:

- Blogger: `https://namablog.blogspot.com/feeds/posts/default`
- WordPress: `https://namablog.com/feed/`
- Medium: `https://medium.com/feed/@nama`
- Substack: `https://nama.substack.com/feed`

Calon anggota bisa mendaftar lewat formulir Issue "Gabung BlogFam" (`.github/ISSUE_TEMPLATE/gabung.yml`). Pengurus menyalin datanya ke `anggota.json`.

## Pengaturan (`config.json`)

| Kunci | Arti |
|---|---|
| `title`, `tagline`, `description` | Nama dan deskripsi situs |
| `url` | Alamat situs (untuk tautan kanonik, feed, sitemap) |
| `domain` | Domain sendiri; ditulis ke berkas `CNAME`. Kosongkan jika memakai `username.github.io` |
| `postsPerPage` | Jumlah tulisan per halaman beranda |
| `maxPostsPerMember` | Batas tulisan yang diambil dari tiap feed |
| `maxPostsTotal` | Batas total tulisan di situs |
| `maxPostAgeDays` | Abaikan tulisan lebih tua dari N hari (0 = tidak dibatasi) |
| `joinUrl` | Tautan tombol "Isi formulir pendaftaran". Bisa diganti dengan Google Form |

## Memasang di GitHub Pages

1. Buat repositori baru di GitHub, lalu unggah semua berkas ini (termasuk folder `.github`).
2. Di repositori: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Buka tab **Actions**, pilih "Bangun & terbitkan situs", klik **Run workflow**. Setelah selesai, situs tayang.
   Tanpa domain sendiri, alamatnya `https://qviu.github.io/blogfam/`.
4. Domain sendiri (blogfam.com): di **Settings → Pages → Custom domain** isi `blogfam.com`, lalu di DNS domain arahkan:
   - record `A` untuk `@` ke `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - record `CNAME` untuk `www` ke `qviu.github.io`
   - centang **Enforce HTTPS** setelah sertifikat siap.

### Pembaruan setiap jam

Workflow `.github/workflows/build.yml` berjalan otomatis setiap jam (menit ke-7), setiap ada commit ke `main`, dan bisa dijalankan manual. Catatan dari GitHub:

- Jadwal kadang terlambat beberapa menit saat GitHub sedang sibuk.
- Pada repositori publik, jadwal otomatis dinonaktifkan GitHub jika repositori tidak ada aktivitas selama 60 hari. Cukup klik "Enable workflow" di tab Actions, atau buat commit apa saja.

### Jika feed anggota sedang gagal

Jika satu blog sedang tidak bisa diakses, tulisannya diambil dari `posts.json` di situs yang sedang tayang, jadi tidak hilang dari beranda. Profil anggota itu menampilkan pemberitahuan kecil. Ringkasan berhasil/gagal tiap feed ada di log Actions dan di `posts.json` (bagian `status`).

## Menjalankan di komputer sendiri

Butuh Node.js 20 atau lebih baru.

```bash
npm install
```

```bash
npm run build
```

```bash
npm run serve
```

Hasilnya ada di folder `_site/`.

## Struktur

```
anggota.json        daftar anggota dan feed-nya
config.json         pengaturan situs
content/            halaman Tentang dan Gabung (HTML biasa)
assets/             CSS, JS, logo, gambar pratinjau
scripts/build.mjs   pengambil feed + pembuat halaman
.github/workflows/  jadwal build tiap jam dan deploy ke Pages
```
