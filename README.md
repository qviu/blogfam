# BlogFam — situs agregator blog anggota (tanpa WordPress)

Situs statis yang mengumpulkan tulisan terbaru dari blog para anggota lewat RSS/Atom, lalu menampilkannya di satu halaman. Dibangun ulang **setiap jam** oleh GitHub Actions dan diterbitkan ke **GitHub Pages**. Tidak ada database, tidak ada WordPress, tidak ada server.

## Isi situs

| Halaman | Isi |
|---|---|
| `/` | Rumah: tulisan terbaru semua anggota (24 per halaman, ada `/halaman/2/` dst.), kotak pencarian, sidebar "Baru menulis" |
| `/anggota/` | Direktori anggota, diurutkan dari yang terakhir menulis, bisa dicari |
| `/anggota/nama-anggota/` | Profil dan semua tulisan satu anggota (berhalaman) |
| `/ngoblog/`, `/buku/`, `/arsip/`, `/rekor/`, `/tentang/`, `/gabung/` | Halaman statis dari folder `content/`, termasuk halaman lama blogfam.com dengan alamat yang sama |
| `/<slug-lama>/` | Alamat tulisan lama blogfam.com, otomatis dialihkan ke tulisan aslinya di blog anggota |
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

Hanya `nama` dan `feed` yang wajib. `avatar` boleh berupa URL foto, atau berkas di situs ini, misalnya `/assets/anggota/michael.jpg` (simpan fotonya di folder `assets/anggota/`, ukuran persegi sekitar 256×256 piksel). `slug` menentukan alamat profil (`/anggota/<slug>/`) dan menghubungkan anggota dengan tulisan arsipnya, jadi jangan diubah untuk anggota lama. Jika seorang anggota pindah atau menggabungkan blog, isi `alias` dengan slug lama (misalnya `"alias": ["rane"]`) agar alamat profil lama dialihkan ke profil barunya. Jika `avatar` kosong, dipakai logo dari feed atau inisial nama. Commit perubahan, dan situs langsung dibangun ulang.

Anggota yang punya beberapa blog memakai `blogs`. Blog pertama dianggap blog utama, dan tulisan dari semua blognya tampil di satu profil dengan nama blog di tiap kartu:

```json
{
  "slug": "salmanbiroe",
  "nama": "Salman Faris",
  "blogs": [
    { "blog": "salmanbiroe - Indonesian Lifestyle Blogger", "url": "https://www.salmanbiroe.com/", "feed": "https://www.salmanbiroe.com/feeds/posts/default" },
    { "blog": "Bluepacker - Indonesian Travel Blogger", "url": "http://www.bluepackerid.com/", "feed": "http://www.bluepackerid.com/feeds/posts/default" }
  ],
  "alias": ["bluepacker"]
}
```

Saat menggabungkan dua anggota menjadi satu, isi `alias` dengan slug anggota lama: profil lamanya dialihkan dan tulisan arsipnya ikut pindah.

Alamat feed yang umum:

- Blogger: `https://namablog.blogspot.com/feeds/posts/default` (jika pemilik blog mematikan feed di Setelan → Feed situs, tulisan diambil dari halaman depan blog, hanya tulisan yang tampil di sana)
- WordPress: `https://namablog.com/feed/`
- Medium: `https://medium.com/feed/@nama`
- Substack: `https://nama.substack.com/feed`

Calon anggota bisa mendaftar lewat formulir Issue "Gabung BlogFam" (`.github/ISSUE_TEMPLATE/gabung.yml`). Pengurus menyalin datanya ke `anggota.json`.

## Data dari situs WordPress lama

Isi database WordPress lama sudah diimpor satu kali dengan `scripts/impor-wordpress.py`:

- `data/arsip.json`: 1.981 tulisan anggota yang pernah tampil di blogfam.com (judul, tautan asli, tanggal, cuplikan, gambar, label). Arsip ini digabung dengan tulisan baru dari feed, jadi riwayat situs tidak hilang.
- `data/alihkan.json`: alamat tulisan lama `blogfam.com/<slug>/` beserta tujuan pengalihannya.
- `content/ngoblog/`, `content/buku/`, `content/arsip/`, `content/rekor.html`: halaman lama.

Database, data pengguna, dan kata sandi **tidak** disimpan di repositori ini.

### Gambar lama

Gambar dari `wp-content/uploads` situs lama yang dipakai halaman Buku, Rekor, dan Lomba disimpan di `static/wp-content/uploads/`, dengan jalur yang sama seperti di situs lama. Satu gambar belum ada: `images/events/krtn06/pemenangterbaik.gif` (halaman pengumuman Lomba Masak 2006). Jika ditemukan, taruh di `static/images/events/krtn06/`. Gambar yang belum ada disembunyikan otomatis.

## Menambah atau mengubah halaman

Buat berkas HTML di `content/`. Jalur berkas menjadi alamat halaman: `content/buku/judul.html` tampil di `/buku/judul/`. Baris pertama berisi judul:

```html
<!-- title: Judul Halaman -->
<p>Isi halaman…</p>
```

Penanda yang bisa dipakai: `{{base}}` (awal alamat situs, pakai untuk tautan internal), `{{title}}`, `{{members}}`, `{{posts}}`, `{{joinUrl}}`.

## Ucapan terjadwal (`data/ucapan.json`)

Ucapan tampil sebagai pita di bawah menu, di semua halaman, hanya pada tanggalnya (waktu WIB). Pengunjung bisa menutupnya dengan tombol ×. Jika ada beberapa ucapan pada tanggal yang sama (misalnya Natal dan Saraswati pada 25 Desember 2027), semuanya tampil berurutan.

```json
[
  { "tanggal": "12-22", "judul": "Selamat Hari Ibu", "pesan": "Terima kasih untuk setiap doa…", "ikon": "/assets/ikon/ibu.svg" },
  { "tanggal": "08-17", "judul": "Dirgahayu Republik Indonesia", "ikon": "🇮🇩" },
  { "tanggal": "2027-03-10", "sampai": "2027-03-11", "judul": "Selamat Idulfitri", "pesan": "Mohon maaf lahir dan batin." }
]
```

| Kolom | Arti |
|---|---|
| `tanggal` | `BB-HH` untuk setiap tahun (mis. `12-22`), atau `TTTT-BB-HH` untuk sekali saja (hari raya yang tanggalnya berubah tiap tahun) |
| `sampai` | Opsional, tanggal terakhir bila ucapan tampil beberapa hari |
| `judul` | Teks tebal di depan |
| `pesan` | Opsional, kalimat lanjutan |
| `ikon` | Opsional, emoji di kiri, atau gambar di situs ini seperti `/assets/ikon/ibu.svg` (simpan di folder `assets/ikon/`) |
| `tautan` | Opsional, alamat untuk tautan "Baca selengkapnya" |

Situs dibangun ulang setiap jam, jadi ucapan muncul paling lambat sekitar pukul 00.10 WIB, dan disembunyikan otomatis begitu tanggalnya lewat. Untuk mencoba tampilannya sebelum tanggalnya: `TODAY=2026-12-22 npm run build`.

## Pengaturan (`config.json`)

| Kunci | Arti |
|---|---|
| `title`, `tagline`, `description` | Nama dan deskripsi situs |
| `url` | Alamat situs (untuk tautan kanonik, feed, sitemap) |
| `domain` | Domain sendiri; ditulis ke berkas `CNAME`. Kosongkan jika memakai `username.github.io` |
| `postsPerPage` | Jumlah tulisan per halaman beranda |
| `maxPostsPerMember` | Batas tulisan yang diambil dari tiap feed |
| `maxPostsTotal` | Batas total tulisan di situs (0 = semua, termasuk arsip) |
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
content/            halaman statis (Tentang, Gabung, Ngoblog, Buku, Arsip, Rekor)
data/               arsip tulisan lama dan daftar alamat lama
static/             berkas yang disalin apa adanya (gambar lama)
assets/             CSS, JS, logo, gambar pratinjau
scripts/build.mjs   pengambil feed + pembuat halaman
scripts/impor-wordpress.py  impor satu kali dari database WordPress lama
.github/workflows/  jadwal build tiap jam dan deploy ke Pages
```
