# Peta

Halaman ini memberi tahu Anda cara menggunakan peta LUC Analytics.

## Dua peta

LUC Analytics memiliki dua peta:

- Peta semua lokasi. Judulnya adalah **Poligon — semua lokasi**. Peta ini menunjukkan batas semua lokasi dalam suatu daftar.
- Peta satu lokasi. Judulnya adalah **Peta lokasi — <name>**. Peta ini menunjukkan batas satu lokasi dan lapisan analisis untuk lokasi tersebut.

Peta semua lokasi tidak menunjukkan lapisan analisis. Peta ini tidak memiliki filter waktu, perbandingan geser, atau kontrol **Hapus data peta**.

### Membuka peta semua lokasi

1. Buka daftar.
2. Tekan **Lihat semua lokasi** di bilah alat di atas tabel.

Peta menunjukkan batas setiap lokasi. Di atas peta, aplikasi menunjukkan nama dan status setiap lokasi.

Untuk menemukan nama suatu lokasi, tekan batasnya di peta. Kotak **Lokasi** menunjukkan nama tersebut. Jika lebih dari satu lokasi ada di titik itu, kotak menunjukkan posisinya, misalnya "1 dari 3". Tekan **Tampilkan lokasi berikutnya di titik ini** untuk melihat nama berikutnya. Tekan **Tutup nama lokasi** untuk menutup kotak.

Kotak **Lokasi** memiliki dua tombol. Tekan **Perbesar ke lokasi** untuk membuka peta lokasi tersebut. Tekan **Detail lokasi** untuk membuka panel **Detail lokasi** lokasi tersebut.

Saat Anda membuka peta suatu lokasi dengan **Perbesar ke lokasi**, baris di atas peta itu memiliki dua tombol. Tekan **Semua lokasi** untuk kembali ke peta semua lokasi. Peta menunjukkan tampilan yang sama dan menyorot lokasi tersebut. Tekan **Detail lokasi** untuk membuka panel **Detail lokasi**.

### Membuka peta satu lokasi

1. Buka daftar.
2. Temukan baris lokasi di tabel.
3. Tekan **PETA** di baris tersebut.

Judul menunjukkan nama lokasi. Jika daftar memiliki nomor urut untuk baris tersebut, judul juga menunjukkannya, misalnya "· Urutan 4".

Anda tidak dapat membuka peta untuk baris semua lokasi.

### Menutup peta

Tekan **×** di kanan atas peta.

## Kontrol peta

Kontrol peta ada di tepi peta. Kontrol ini memiliki tombol berikut:

- **+** (**Perbesar**)
- **−** (**Perkecil**)
- **⤢** (**Perbesar ke lokasi**). Tombol ini menggerakkan peta sehingga semua batas muat di tampilan.

## Chip dan panel

Tombol-tombol kecil di peta membuka panel. Panduan ini menyebut tombol-tombol ini "chip". Saat Anda menekan chip, panelnya terbuka. Jika peta sempit, chip hanya menunjukkan ikon.

| Chip | Sudut | Isi panel |
|---|---|---|
| **Lapisan** | Kiri atas | Baris-baris lapisan dan legenda |
| **Periode tanggal** | Kiri atas | Filter waktu (hanya peta satu lokasi) |
| **Versi set data** | Kiri atas | Versi data lapisan (hanya peta satu lokasi) |
| **Hapus data peta** | Kiri atas | Kontrol yang menghapus data peta yang tersimpan (hanya peta satu lokasi) |
| **Peta dasar & perbandingan** | Kanan atas | Peta dasar, tanggal citra, dan **Bandingkan A / B** |
| **Gaya** | Kanan bawah | Warna dan garis |
| **Konfigurasi** | Kanan bawah | Templat legenda peta |

Di peta satu lokasi, sudut kiri bawah memiliki tiga chip lagi: **Lapisan analisis**, **Detail sel** dan chip zum (**Zum langsung <z>**).

Di peta semua lokasi, chip **Peta dasar & perbandingan** hanya muncul jika Anda dapat memilih lebih dari satu peta dasar, atau jika peta dasar memiliki tanggal.

## Lapisan analisis

Chip **Lapisan analisis** menunjukkan atau menyembunyikan semua lapisan analisis pada saat yang sama.

1. Tekan **Lapisan analisis** untuk menyembunyikan lapisan analisis.
2. Tekan **Lapisan analisis** lagi untuk menunjukkannya.

**CATATAN:** Pastikan bahwa Anda melihat chip ini setiap kali Anda membuka peta. Lapisan analisis menyala setiap kali Anda membuka peta atau pergi ke lokasi lain.

## Lapisan dan legenda peta

Panel **Lapisan** adalah legenda peta. Panel ini memiliki satu baris untuk setiap lapisan. Setiap baris memiliki kotak centang, contoh warna, dan nama lapisan.

Peta satu lokasi memiliki lapisan berikut:

- **Jendela piksel JRC**
- **Jendela piksel SBTN**
- **Jendela piksel peringatan**
- **Jendela piksel TCL**
- **Batas persil**
- **Halo pilihan**

Peta satu lokasi dari tab **FAKTOR EMISI** hanya memiliki **Jendela piksel tinjauan balik FE**, **Batas persil** dan **Halo pilihan**. Lihat [Tab FAKTOR EMISI dan petanya](#tab-faktor-emisi-dan-petanya).

Peta semua lokasi hanya memiliki **Batas persil** dan **Halo pilihan**.

### Grup peta

Aplikasi menyimpan pengaturan peta dalam dua grup:

- **Pasca-2020 & peringatan**: peta dari tab **PENILAIAN RISIKO PASCA-2020** dan tab **PERINGATAN GANGGUAN TERBARU**, serta peta semua lokasi.
- **FE**: peta dari tab **FAKTOR EMISI**.

Setiap grup menyimpan lapisan terlihatnya sendiri, intensitasnya sendiri, dan peta dasarnya sendiri. Perubahan di satu grup tidak mengubah grup yang lain.

### Menunjukkan atau menyembunyikan lapisan

1. Tekan **Lapisan**.
2. Pilih kotak centang lapisan untuk menunjukkannya.
3. Kosongkan kotak centang lapisan untuk menyembunyikannya.

Jika aplikasi tidak dapat menunjukkan suatu lapisan, Anda tidak dapat memilih kotak centangnya. Sebuah catatan menggantikan nama lapisan, misalnya **[Tidak ada data TCL yang tertangkap]**.

### Mengubah intensitas lapisan

Setiap lapisan jendela piksel memiliki kontrol intensitas dari 0 sampai 100 %.

1. Tekan **Lapisan**.
2. Geser penggeser di baris lapisan. Anda juga dapat mengetik angka dari 0 sampai 100 di kotak.

### Kontrol lain di legenda peta

- **Tampilkan batas sel** menunjukkan garis di sekitar setiap sel.
- **Tampilkan kepadatan** menunjukkan kotak di setiap sel saat Anda memperkecil tampilan. Ukuran kotak menunjukkan bagian piksel yang memiliki kehilangan atau peringatan.

### Legenda

**Legenda** di panel **Lapisan** memberi tahu Anda arti tanda-tanda di peta:

- **Abu-abu: belum sepenuhnya dihitung**
- **Garis putus-putus: tepi area yang dipetakan**
- **Tanpa warna di dalamnya: netral, semua piksel dihitung, tidak ada yang positif untuk pilihan ini.**
- **Ukuran kotak: bagian piksel dengan kehilangan/peringatan (tampilan diperkecil)**. Baris ini hanya muncul saat sel lebih besar dari piksel sumber.

Untuk lapisan peringatan, legenda peta menunjukkan **Peringatan: keyakinan tertinggi** dan **Peringatan: keyakinan tinggi** di tampilan asli. Di tampilan dengan sel yang lebih besar, legenda peta menunjukkan **Peringatan (tinggi + tertinggi)**.

## Gaya

Panel **Gaya** memungkinkan Anda mengubah warna dan garis lapisan.

- Pilih warna untuk setiap lapisan. Palet dan **Warna cepat** tersedia. Tekan **Sunting warna cepat** untuk mengubah warna cepat.
- Ubah **Ketebalan** **Garis batas**. **Opasitas**-nya selalu 100 %.
- Ubah warna, **Ketebalan** dan **Opasitas** **Halo pilihan**.

Jika suatu warna dekat dengan warna lapisan data, panel menunjukkan pesan peringatan. Perbedaan antara dua lapisan yang warnanya dekat dapat sulit dilihat.

**Legenda rona & keyakinan peringatan** menunjukkan warna dua tingkat keyakinan peringatan.

## Konfigurasi tersimpan

Konfigurasi menyimpan pengaturan peta Anda dalam sebuah file. Nama file berakhir dengan ".mpky". Konfigurasi menyimpan item berikut:

- Lapisan yang terlihat, intensitasnya, dan **Tampilkan batas sel**.

- Warna, ketebalan, dan opasitas garis.

- Peta dasar yang ditunjukkan peta, tanggal citra, dan tingkat zum.

- Tahun kehilangan dan tanggal peringatan.

Setiap konfigurasi menyimpan pengaturan kedua grup peta, **Pasca-2020 & peringatan** dan **FE**. Untuk setiap grup, konfigurasi menyimpan lapisan yang terlihat, intensitasnya, dan peta dasar. Lihat [Grup peta](#grup-peta).

### Tempat aplikasi menyimpan konfigurasi

Aplikasi menyimpan setiap konfigurasi sebagai satu file di satu folder pada komputer yang menjalankan aplikasi. Daftar **Konfigurasi tersimpan** menunjukkan file di folder itu. Daftar ini sama untuk setiap orang yang menggunakan aplikasi, dari setiap browser dan setiap perangkat.

Panel menunjukkan folder setelah "Folder penyimpanan:". Tekan **Salin** untuk menyalin jalur folder.

Untuk menggunakan folder lain, atur `ui.map_configurations_dir` di file konfigurasi, lalu mulai aplikasi lagi. Pada instalasi Docker, folder bawaan ada di volume `/data`.

### Menyimpan konfigurasi

1. Tekan **Konfigurasi**.
2. Tekan **Simpan sebagai baru…**.
3. Ketik nama di **Nama konfigurasi baru**, atau pertahankan nama yang diberikan aplikasi.
4. Tekan **Simpan**.

Aplikasi langsung menulis file di folder. Browser tidak mengunduh file. Jika konfigurasi dengan nama yang sama sudah ada, aplikasi bertanya kepada Anda. Tekan **Ganti** atau **Batal**.

### Menggunakan konfigurasi

1. Tekan **Konfigurasi**.
2. Di **Konfigurasi tersimpan**, pilih konfigurasi.
3. Tekan **Gunakan**.

Aplikasi menerapkan pengaturan setiap grup ke peta grup tersebut. Panel kemudian menunjukkan nama dan grupnya, misalnya "Memakai mapkey_0001.mpky: Pasca-2020 & peringatan, FE". Daftar menunjukkan "dipakai" di samping konfigurasi itu.

File dari versi sebelumnya dapat memiliki pengaturan untuk satu grup peta saja. Jika file tidak memiliki pengaturan untuk grup peta ini, panel menunjukkan "<name> tidak memiliki pengaturan untuk peta ini. Cakupannya: <groups>".

### Menyimpan perubahan ke konfigurasi

Setelah Anda menggunakan konfigurasi, chip **Konfigurasi** menunjukkan namanya. Jika Anda kemudian mengubah lapisan, intensitas, peta dasar, warna, atau garis, chip menunjukkan "<name> - perubahan belum disimpan". Aplikasi tidak membandingkan tingkat zum, tanggal citra, dan filter waktu.

Untuk menyimpan perubahan di konfigurasi yang sama, tekan **Konfigurasi**, lalu tekan **Simpan perubahan ke <name>**.

### Mengganti nama atau menghapus konfigurasi

1. Tekan **Konfigurasi**.
2. Di **Konfigurasi tersimpan**, pilih konfigurasi.
3. Tekan **Ganti nama** atau **Hapus**.
4. Untuk **Ganti nama**, ketik nama baru, lalu tekan **Ganti nama**. Untuk **Hapus**, baca pesan "Hapus file ini? <path>", lalu tekan **Hapus**.

**Hapus** menghapus file dari folder. Peta mempertahankan pengaturannya saat ini.

### Menyalin konfigurasi ke atau dari komputer Anda

- Untuk mendapatkan salinan konfigurasi sebagai file, pilih konfigurasi di daftar, lalu tekan **Unduh salinan**. Browser mengunduh file.

- Untuk menambah file konfigurasi dari komputer Anda, tekan **Tambah dari komputer ini…** dan pilih file. Aplikasi menyalin file ke folder dan menggunakannya. Jika konfigurasi dengan nama yang sama dan pengaturan yang berbeda sudah ada, aplikasi bertanya kepada Anda sebelum menggantinya.

Jika file bukan file konfigurasi yang benar, peta tidak berubah. Panel menunjukkan kesalahan, misalnya "Ini bukan berkas templat legenda peta."

### Konfigurasi dari versi sebelumnya

Versi sebelumnya menyimpan konfigurasi di browser. Jika browser memiliki konfigurasi seperti itu, panel menunjukkan "Konfigurasi yang disimpan versi sebelumnya di browser ini: <n>." Tekan **Pindahkan ke folder** untuk menulisnya ke folder.

## Peta dasar

Peta dasar adalah gambar peta di bawah batas dan lapisan. Panel **Peta dasar & perbandingan** hanya menunjukkan peta dasar yang dapat Anda gunakan.

| Peta dasar | Kredensial yang diperlukan | Tanggal | Peta |
|---|---|---|---|
| **OpenStreetMap** | Tidak ada | Tidak | Kedua peta |
| **Satelit** | Kunci untuk penyedia ubin Anda, di luar halaman **Pengaturan**. Lihat [Peta dasar Satelit](#peta-dasar-satelit). | Tidak | Kedua peta |
| **Google Maps** | Google Maps | Tidak | Kedua peta |
| **Google Satellite** | Google Maps | Tidak | Kedua peta |
| **Planet** | Planet | Bulan | Hanya peta satu lokasi |
| **Sentinel-2 (Copernicus Data Space)** | Copernicus (CDSE) | Hari | Kedua peta |
| **Peta terang** | Kunci CARTO gratis milik Anda sendiri, di luar halaman **Pengaturan**. Lihat [Peta dasar Peta terang](#peta-dasar-peta-terang). | Tidak | Kedua peta |

Tambahkan kredensial Google Maps, Planet, dan Copernicus (CDSE) di **Pengaturan > Kredensial**. Lihat [Pengaturan](06-settings.md).

### Peta dasar Sentinel-2

Di image Docker, **Sentinel-2 (Copernicus Data Space)** menyala saat kontainer dimulai untuk pertama kali. Kontainer membuat `/data/config.yaml` dari `config.example.yaml`, dan file tersebut menyalakan penyedia Copernicus. Anda hanya menambahkan **ID instans** pada kartu **cdse** di **Pengaturan > Kredensial**. Kemudian peta dasar muncul di panel **Peta dasar & perbandingan**.

**CATATAN:** Instalasi dari image yang lebih lama tetap menggunakan `/data/config.yaml` lamanya, karena kontainer tidak pernah mengubah file konfigurasi yang sudah ada. Di file tersebut, penyedia Copernicus mati (`cdse_enabled: false`) dan templat ubin kosong. Peta dasar tidak muncul sampai Anda mengubah file tersebut. Salin baris-baris `cdse_` di bawah `maps:` dari `/app/config.example.yaml` di dalam kontainer. Lihat [File konfigurasi](06-settings.md#file-konfigurasi).

### Peta dasar Satelit

Tidak ada bagian halaman **Pengaturan** yang dapat mengatur kunci peta dasar **Satelit**. Aplikasi hanya menunjukkan peta dasar ini jika Anda melakukan langkah-langkah berikut:

1. Letakkan kunci di variabel lingkungan `SATELLITE_TILES_API_KEY`. Anda juga dapat meletakkannya di Docker secret dengan nama yang sama, atau, saat aplikasi berjalan di komputer Windows (langsung atau di WSL), di luar Docker, di Windows Credential Manager. Di image Docker, gunakan variabel lingkungan atau Docker secret.
2. Di file konfigurasi, atur `maps.satellite_tiles_url_template`. Nilainya harus berisi `__APIKEY__` di tempat kunci.
3. Di file konfigurasi, atur `maps.satellite_tiles_attribution`.
4. Mulai ulang aplikasi.

**CATATAN:** Aplikasi tidak menggunakan kunci yang Anda tulis di `maps.satellite_tiles_api_key`.

### Peta dasar Peta terang

Peta dasar **Peta terang** adalah peta abu-abu muda (CARTO Positron) yang membuat lapisan berwarna mudah dilihat. Aplikasi tidak menyertakan kunci, dan hanya menampilkan peta dasar ini setelah Anda menambahkan kunci Anda sendiri. Sebelum itu, OpenStreetMap tetap menjadi peta dasar bawaan. Saat kunci sudah diatur, **Peta terang** menjadi peta dasar bawaan grup peta **FE**. Grup peta **Pasca-2020 & peringatan** tetap menggunakan OpenStreetMap sebagai peta dasar bawaannya. Lihat [Grup peta](#grup-peta). Untuk menggunakannya:

1. Dapatkan kunci CARTO basemaps gratis di <https://carto.com/basemaps/apikey/>.
2. Letakkan kunci di variabel lingkungan `LIGHT_TILES_API_KEY`. Anda juga dapat meletakkannya di Docker secret dengan nama yang sama, di Windows Credential Manager (hanya saat aplikasi berjalan di komputer Windows (langsung atau di WSL), di luar Docker), atau di penyimpanan rahasia terenkripsi (seperti untuk **Satelit**). Di image Docker, gunakan variabel lingkungan atau Docker secret. Tidak ada bagian halaman **Pengaturan** yang mengatur kunci ini.
3. Di berkas konfigurasi, atur `maps.light_tiles_url_template` ke `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png?key=__APIKEY__`. Biarkan `__APIKEY__` di tempat kunci.
4. Di berkas konfigurasi, atur `maps.light_tiles_attribution` ke `© OpenStreetMap contributors, © CARTO`. Peta harus selalu menampilkan kredit ini (<https://carto.com/attribution/>).
5. Mulai ulang aplikasi.

**Penggunaan gratis.** Ketentuan dibaca pada 2026-11-12 di <https://carto.com/legal/basemap-terms> (terakhir diperbarui: 2026-09-29): CARTO menyediakan peta dasar tanpa biaya bagi pelanggan yang memakai kunci yang diterbitkan CARTO, hingga 5.000.000 permintaan tile per bulan kalender untuk penggunaan nonkomersial dan 1.000.000 per bulan kalender untuk penggunaan komersial. Di atas batas ini, Anda memerlukan paket berbayar CARTO Basemaps. Baca ketentuan terbaru sebelum Anda men-deploy, karena CARTO dapat mengubahnya.

### Memilih peta dasar

1. Tekan **Peta dasar & perbandingan**.
2. Tekan nama peta dasar.

Aplikasi menyimpan pilihan Anda untuk peta berikutnya dari grup peta yang sama. Jika Anda tidak memilih peta dasar untuk suatu grup peta, aplikasi menggunakan peta dasar bawaan grup tersebut. Jika peta dasar Anda tidak tersedia, peta menunjukkan **OpenStreetMap**. Untuk grup peta **FE**, peta dasar bawaan adalah **OpenStreetMap**.

Jika ubin peta dasar tidak dimuat, peta menunjukkan salah satu dari pesan berikut:

- Untuk peta dasar tanpa tanggal: "Ubin peta dasar tidak tersedia — periksa kunci penyedia."

- Untuk peta dasar dengan tanggal: "Ubin peta dasar tidak tersedia — periksa kunci penyedia atau periode yang dipilih."

### Memilih tanggal citra

Peta dasar dengan tanggal tidak menunjukkan gambar sampai memiliki tanggal.

Untuk **Planet**, peta menunjukkan "Pilih tahun dan bulan untuk memuat citra." Lakukan langkah-langkah berikut:

1. Tekan **Pilih tanggal** di pesan tersebut. Anda juga dapat menekan **Peta dasar & perbandingan**.
2. Geser penggeser **Citra per**. Anda juga dapat mengetik bulan di kotak sebagai TTTT.BB, misalnya 2024.03.

Untuk **Sentinel-2 (Copernicus Data Space)**, tanggalnya adalah hari ini saat Anda membuka peta. Untuk mengubahnya, ketik tanggal di **Citra per**. Peta menunjukkan citra terbaru pada atau sebelum tanggal tersebut.

## Perbandingan geser

Perbandingan geser menunjukkan dua tanggal citra di satu peta. Waktu A ada di kiri. Waktu B ada di kanan. Anda hanya dapat menggunakan perbandingan geser di peta satu lokasi, dengan peta dasar yang memiliki tanggal.

1. Tekan **Peta dasar & perbandingan**.
2. Tekan **Bandingkan A / B**.
3. Pilih tanggal untuk **Waktu A**.
4. Pilih tanggal untuk **Waktu B**.
5. Tekan **Terapkan**.

Sebelum Anda menekan **Terapkan**, peta tidak berubah, dan panel menunjukkan "Atur Waktu A dan Waktu B, lalu tekan Terapkan." Saat Anda menekan **Terapkan**, garis vertikal membagi peta. Untuk mengubah tanggal, pilih tanggal baru dan tekan **Terapkan** lagi. Pegangan pada garis menunjukkan kedua tanggal, misalnya "◀ 2024.03 │ 2025.03 ▶". Chip **Peta dasar & perbandingan** juga menunjukkan kedua tanggal.

Untuk menggerakkan garis, lakukan salah satu dari langkah berikut:

- Geser pegangan dengan penunjuk.

- Tekan pegangan, lalu tekan tombol panah. Garis bergerak 5 % setiap kali Anda menekan tombol panah.

- Tekan **Home** atau **End** untuk menggerakkan garis ke tepi kiri atau tepi kanan.

Untuk menghentikan perbandingan geser, tekan **Bandingkan A / B** lagi.

Jika peta dasar tidak memiliki tanggal, **Bandingkan A / B** tidak tersedia. Panel menunjukkan "Perbandingan tidak tersedia: peta dasar ini tidak memiliki tanggal untuk dipilih."

## Filter waktu di peta

Chip **Periode tanggal** membuka **Filter waktu**. Filter ini hanya mengubah peta. Filter ini tidak mengubah tabel.

Saat Anda membuka peta, peta menggunakan tahun kehilangan dan tanggal peringatan dari tab.

Jika area terlalu besar untuk analisis lokal, panel menunjukkan "Panel ini belum diisi."

### Memilih tahun kehilangan

1. Tekan **Periode tanggal**.
2. Pilih tahun pertama di kotak kiri.
3. Pilih tahun terakhir di kotak kanan.

Untuk memilih semua tahun, tekan **Rentang penuh**.

Untuk memilih tahun-tahun yang tidak berada dalam satu rentang berkelanjutan, lakukan langkah-langkah berikut:

1. Tekan **Pilih tahun tertentu…**.
2. Pilih kotak centang setiap tahun yang Anda inginkan.
3. Tekan **Selesai**.

Jika tahun-tahunnya tidak berkelanjutan, panel menunjukkan "Menampilkan persis tahun-tahun yang dipilih — ini bukan rentang berkelanjutan. Sunting di tampilan daftar." Untuk mengubah tahun kembali menjadi rentang berkelanjutan, tekan **Sunting sebagai rentang**.

### Memilih tanggal peringatan

Kontrol tanggal peringatan menunjukkan **Tanggal peringatan:** dan rentangnya, atau **Tanggal peringatan: apa pun**.

1. Tekan **Periode tanggal**.
2. Tekan kontrol tanggal peringatan.
3. Lakukan salah satu dari langkah berikut:
   - Tekan **Pasca-TCL** atau **Tahun berjalan**.
   - Ketik tanggal di **Tanggal mulai:** dan di **Tanggal akhir:**, lalu tekan **Terapkan rentang**.

**Pasca-TCL** memilih semua tanggal peringatan yang dimiliki data. **Tahun berjalan** memilih tanggal dari 1 Januari tahun ini sampai tanggal peringatan terakhir.

### Mengecilkan filter waktu

Tekan panah di sebelah **Filter waktu** untuk mengecilkan panel. Ringkasan singkat menunjukkan tahun kehilangan dan tanggal peringatan, misalnya "Tahun kehilangan 2021–2023" dan "Peringatan: tanggal apa pun".

## Tab peringatan

Tab **PERINGATAN GANGGUAN TERBARU** menunjukkan peringatan untuk setiap lokasi dalam daftar. Bilah alat memiliki kontrol jendela peringatan, **⬇ Unduh CSV** dan **Lihat semua lokasi**. Untuk file CSV, lihat [Ekspor](05-exports.md).

### Mengubah jendela peringatan

Kontrol jendela peringatan menunjukkan **Peringatan**, tanggal mulai, dan tanggal akhir. Jika Anda mengatur tanggal sendiri, kontrol juga menunjukkan **(kustom)**.

1. Tekan kontrol jendela peringatan.
2. Lakukan salah satu dari langkah berikut:
   - Tekan **Pasca-TCL** atau **Tahun berjalan**.
   - Ketik tanggal di **Tanggal mulai:** dan di **Tanggal akhir:**, lalu tekan **Terapkan rentang**.
3. Tekan **×** untuk menutup kontrol.

Anda tidak dapat memilih tanggal sebelum tanggal peringatan pertama atau setelah tanggal peringatan terakhir. Kontrol menunjukkan rentang dalam teks "Peringatan dihitung dari <date> hingga <date>, tanggal terakhir dalam data peringatan. Kedua tanggal disertakan." Jika tanggal tersebut tidak dapat dikonfirmasi, baris itu menyatakannya. Saat Anda menetapkan tanggal akhir sendiri, baris itu menyebutkan tanggal tersebut. Jika daftar tidak mencatat asal tanggal akhirnya, baris itu tidak muncul.

Untuk kembali ke rentang bawaan, tekan **Atur ulang ke otomatis**.

Jika belum ada data untuk tahun ini, **Tahun berjalan** tidak tersedia.

Jendela peringatan mengubah tabel dan file CSV. Saat Anda membuka peta suatu lokasi dari tab ini, peta menggunakan tanggal peringatan yang sama.

## Tab FAKTOR EMISI dan petanya

Tab **FAKTOR EMISI** menunjukkan faktor emisi untuk setiap lokasi. Untuk kolom-kolom, lihat [03-analysis-and-results.md](03-analysis-and-results.md). Tab ini memiliki tombol **Lihat semua lokasi**. Tab ini juga memiliki tombol **PETA** di baris setiap lokasi, tetapi hanya saat aplikasi memiliki set data **Kehilangan tutupan pohon untuk penghitungan emisi (2001-2025)**. Lihat [06-settings.md](06-settings.md).

Saat Anda menekan **PETA** di baris tab ini, peta lokasi membuka dengan lapisan **Jendela piksel tinjauan balik FE**. Peta ini tidak memiliki lapisan **Jendela piksel JRC**, **Jendela piksel SBTN**, **Jendela piksel TCL** dan **Jendela piksel peringatan**. Untuk melihat lapisan-lapisan ini, buka peta dari tab **PENILAIAN RISIKO PASCA-2020** atau tab **PERINGATAN GANGGUAN TERBARU**.

Lapisan menunjukkan piksel kehilangan tutupan pohon yang dapat dihitung faktor emisi. Lapisan menunjukkan lebih banyak piksel daripada piksel yang memiliki emisi lebih dari nol. Informasi tentang sel dan baris "Data:" menyebutkan lapisan "TCL untuk emisi". Lihat "Informasi tentang sel" di bawah.

Panel **Filter waktu** memiliki kontrol **Tahun tinjauan balik emisi** untuk lapisan ini. Pada mulanya, lapisan menunjukkan 20 tahun yang digunakan faktor untuk **Tahun pelaporan** tab. Panel yang dikecilkan menunjukkan, misalnya, "Look-back emisi 2006–2025". Anda mengubah tahun-tahun dengan cara yang sama seperti tahun kehilangan. Lihat "Memilih tahun kehilangan" di atas.

**CATATAN:** Kontrol **Tahun tinjauan balik emisi** mengubah hanya peta. Kontrol ini tidak mengubah faktor emisi dalam tabel.

Kunci peta memiliki **Legenda** yang sama seperti peta-peta lainnya. Lapisan **Jendela piksel tinjauan balik FE** memiliki kotak centang sendiri dan kontrol intensitas sendiri di panel **Lapisan**.

## Detail sel dan resolusi peta

Peta satu lokasi menunjukkan data dalam sel. Sel asli adalah satu piksel sumber. Di tampilan asli, peta menunjukkan pesan "Piksel 10 m: peringatan yang lebih gelap memiliki keyakinan tertinggi, yang lebih terang memiliki keyakinan tinggi."

Chip **Detail sel** mengatur ukuran sel:

- **Resolusi maksimum** meminta sel terkecil yang dapat ditunjukkan peta.

- **Resolusi otomatis** membiarkan aplikasi memilih ukuran sel untuk tingkat zum.

Chip menunjukkan mode dan rasio ukuran sel terhadap piksel sumber. Misalnya, **Detail sel · Resolusi maksimum, 1x** menunjukkan sel asli. **Detail sel · Resolusi otomatis, 4x** menunjukkan sel yang 4 kali piksel sumber.

Setiap kali Anda membuka peta suatu lokasi, modenya adalah Resolusi maksimum.

### Mengubah detail sel

Tekan **Detail sel**. Mode berubah dari Resolusi maksimum ke Resolusi otomatis, atau dari Resolusi otomatis ke Resolusi maksimum.

### Saat resolusi maksimum tidak mungkin

Terkadang peta tidak dapat menunjukkan sel asli. Kemudian chip menunjukkan Resolusi otomatis dan tanda peringatan. Tekan tanda peringatan atau letakkan penunjuk di atasnya untuk membaca penyebabnya:

- "Sel asli lebih kecil dari satu piksel layar pada tingkat zum ini. Perbesar untuk resolusi maksimum."

- "Sel asli tidak dapat digambar untuk tampilan sebesar ini. Perbesar untuk resolusi maksimum."

### Tampilan dengan sel yang lebih besar

Saat sel lebih besar dari piksel sumber, setiap sel adalah ringkasan dari banyak piksel. Sel yang berwarna menunjukkan bahwa ada kehilangan atau peringatan di sel tersebut. Ukuran kotak di sel menunjukkan bagian piksel dengan kehilangan atau peringatan.

Di peta tab **FAKTOR EMISI**, kotak di sel juga menunjukkan tahun kehilangan. Ukuran kotak menunjukkan bagian sel dengan kehilangan. Kotak memiliki cincin dalam kelompok lima tahun. Kehilangan tertua ada di bagian luar dan kehilangan terbaru ada di tengah. Luas setiap cincin menunjukkan bagiannya dari kehilangan.

Saat Anda memperkecil dari tampilan asli, peta menunjukkan "Diperkecil: peringatan menunjukkan kepadatan melalui ukuran kotak. Perbesar ke piksel 10 m untuk melihat keyakinan." Pesan tertutup setelah 8 detik.

Jika server membuat sel lebih besar agar tetap dalam batasnya, peta menunjukkan "Dikecilkan agar sesuai anggaran — <n>x sumber".

Jika Anda memperkecil terlalu jauh, peta menunjukkan "Perbesar untuk melihat data peta. Pada zum ini, sel akan lebih kecil dari 2 piksel layar."

### Chip zum

Chip zum menunjukkan tingkat zum, misalnya **Zum langsung 14**. Tekan chip ini untuk melihat skala:

- Jarak di permukaan bumi untuk satu piksel layar, misalnya "~9 m per piksel layar".

- Ukuran satu sel di permukaan bumi, misalnya "sel ~10 m".

- Rasio sel terhadap piksel sumber, misalnya "sel 1x sumber".

**CATATAN:** Ukuran-ukuran ini adalah nilai perkiraan di khatulistiwa. Ukuran timur-barat di permukaan bumi berubah menurut lintang.

## Informasi tentang sel

Letakkan penunjuk di atas sel untuk melihat datanya. Anda juga dapat memindahkan fokus ke peta. Kemudian peta memberikan data untuk sel di tengah peta.

Data sel menunjukkan:

- Posisi sel, misalnya "Sel 12 / 40".

- Satu baris untuk setiap lapisan, misalnya "TCL: kehilangan" atau "Peringatan: keyakinan tertinggi".

- Di tampilan dengan sel yang lebih besar, kepadatan: rendah, sedang, atau tinggi.

- Di peta tab **FAKTOR EMISI**, di tampilan dengan sel yang lebih besar, satu baris untuk setiap kelompok lima tahun dengan kehilangan, misalnya "2016–2020: sekitar 1,16 ha (38 % sel)". Luas ini adalah nilai perkiraan.

Status sel lainnya adalah "Netral: semua piksel dihitung, tidak ada yang positif untuk pilihan ini." dan "Tidak dipetakan: tidak ada yang dihitung di sini."

## Versi set data

Panel **Versi set data** menunjukkan versi data setiap lapisan, misalnya "TCL: <date>".

Jika daftar tidak mencatat versi datanya, chip menunjukkan **Data terbaru**. Panel memberi tahu Anda bahwa peta menunjukkan data terbaru yang tersedia. Untuk mencatat versi, jalankan daftar lagi.

## Menghapus data peta

Peta satu lokasi menyimpan data peta hasil perhitungannya di komputer Anda. Anda dapat menghapus data ini. Peta menghitung data lagi saat Anda membukanya berikutnya.

**CATATAN:** Kedua tindakan hapus tidak menghapus lokasi, batasnya, atau angka-angka di tabel.

### Menghapus data satu lokasi

1. Tekan **Hapus data peta**.
2. Tekan **Hapus**.

Tindakan ini menghapus data peta lokasi yang tersimpan. Tindakan ini tetap menyimpan sel yang juga digunakan daftar lain. Panel memberi tahu Anda jumlah data yang dihapusnya.

### Menghapus total data satu lokasi

**PERINGATAN:** Pastikan bahwa Anda membaca nama-nama daftar di dialog. Hapus total juga menghapus data peta yang digunakan daftar lain, dan peta daftar tersebut harus menghitung lagi.

1. Tekan **Hapus data peta**.
2. Tekan **Hapus total…**.
3. Baca dialog. Jika daftar lain menggunakan data ini, dialog memberikan nama-namanya.
4. Tekan **Hapus total** untuk melanjutkan, atau tekan **Batal** untuk berhenti.

Untuk menghapus data peta banyak daftar, gunakan **Pengaturan**. Lihat [Pengaturan](06-settings.md).
