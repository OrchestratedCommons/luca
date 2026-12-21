# Analisis dan hasil

Halaman ini memberi tahu Anda cara menganalisis daftar dan cara membaca hasil analisis.

## Saat aplikasi menganalisis daftar

Aplikasi menganalisis daftar dalam dua kasus:

- Saat Anda menekan **Unggah dan analisis** di halaman **Buat daftar baru**.
- Saat Anda menekan **Jalankan ulang dengan data terkini** untuk daftar yang Anda miliki.

Aplikasi menganalisis setiap lokasi dalam daftar satu per satu. Hasil suatu lokasi baru muncul saat analisis lokasi tersebut selesai. Lihat [Aturan untuk hasil yang tidak lengkap](#aturan-untuk-hasil-yang-tidak-lengkap).

## Memantau analisis unggahan

Setelah Anda menekan **Unggah dan analisis**, halaman **Menganalisis unggahan…** muncul. Halaman ini menunjukkan bilah kemajuan. Jika pekerjaan menunggu server, halaman juga menunjukkan "Menunggu dalam antrean…".

Saat aplikasi mengetahui jumlah lokasi di file, halaman menunjukkan hitungan. Contohnya adalah "57 / 278 petak dianalisis". Hitungan ini memberi tahu Anda bahwa aplikasi telah menganalisis 57 dari 278 lokasi.

Anda dapat pergi ke halaman lain selama analisis berlanjut. Halaman **Daftar lokasi** kemudian menunjukkan pesan, misalnya "Unggahan sedang berjalan — 57 / 278 petak dianalisis." Untuk kembali ke halaman kemajuan, tekan **Lanjutkan**.

Jika daftar memiliki faktor emisi, halaman menampilkan satu baris kemajuan untuk setiap analisis. Baris pertama adalah **PENILAIAN RISIKO PASCA-2020 + PERINGATAN GANGGUAN TERBARU**. Baris kedua adalah **FAKTOR EMISI**. Setiap baris memiliki hitungan, misalnya "57 / 278 petak dianalisis". Saat semua baris selesai, halaman menunjukkan "Menyimpan hasil…".

Jika Anda menekan **Hentikan & simpan** selama analisis faktor emisi, daftar menyimpan hasil Pasca-2020 dan peringatan untuk setiap lokasi yang telah dianalisis aplikasi. Daftar menandai faktor emisi sebagai tidak lengkap untuk lokasi yang tidak dicapai analisis.

### Menghentikan analisis unggahan

Halaman **Menganalisis unggahan…** memiliki dua tombol yang menghentikan analisis. Anda dapat menekannya hanya selama analisis berlanjut.

**PERINGATAN:** Jangan tekan **Batal** jika Anda ingin menyimpan hasil. **Batal** menghapus unggahan dan semua hasilnya.

- Tekan **Batal** untuk menghentikan analisis dan membuang unggahan. Kemudian halaman menunjukkan "Unggahan dibatalkan."
- Tekan **Hentikan & simpan** untuk menghentikan analisis dan menyimpan lokasi yang telah dianalisis aplikasi. Kemudian halaman menunjukkan "Menghentikan unggahan dan menyimpan lokasi yang sudah dianalisis…".

**PERHATIAN:** Jangan gunakan daftar dari **Hentikan & simpan** sebagai hasil lengkap. Daftar tersebut tidak berisi lokasi yang tidak dianalisis aplikasi.

Setelah **Hentikan & simpan**, halaman **Daftar dibuat** menunjukkan catatan, misalnya "pemuatan daftar tidak lengkap pada 57 dari 278 lokasi". Aplikasi menandai daftar ini sebagai tidak lengkap. Lihat [Aturan untuk hasil yang tidak lengkap](#aturan-untuk-hasil-yang-tidak-lengkap).

### Meninjau dan menyimpan daftar

Saat analisis semua lokasi selesai, halaman **Tinjau catatan yang dianalisis** muncul. Halaman **Daftar lokasi** kemudian menunjukkan "Sebuah unggahan menunggu peninjauan Anda." dan tombol **Tinjau**.

Halaman **Tinjau catatan yang dianalisis** menunjukkan tiga angka:

- **Lokasi**: jumlah lokasi di file.

- **Berhasil dianalisis**: jumlah lokasi yang dianalisis aplikasi tanpa kesalahan.

- **Kesalahan**: jumlah lokasi yang memiliki kesalahan.

Tabel di bawah angka-angka tersebut menunjukkan setiap lokasi. Kolomnya adalah **Urutan muat**, **Nama**, **Tahap**, **Status** dan **Penjelasan**. **Tahap** memberi tahu Anda apakah kesalahan terjadi saat aplikasi membaca file (**Pembacaan**) atau selama analisis (**Analisis**). **Status** adalah **Berhasil** atau **Kesalahan**. **Penjelasan** memberi tahu Anda penyebab kesalahan.

Untuk menyimpan daftar, lakukan langkah-langkah berikut:

1. Baca tabel dan pastikan bahwa hasilnya benar.
2. Tekan **Simpan daftar**.
3. Saat halaman **Daftar dibuat** muncul, tekan **Lihat daftar**.

Jika Anda tidak menginginkan daftar tersebut, tekan **Buang**.

**CATATAN:** Jangan menunggu terlalu lama sebelum Anda menekan **Simpan daftar**. Aplikasi menyimpan unggahan yang tidak Anda simpan hanya untuk waktu yang terbatas. Setelah waktu tersebut, aplikasi menunjukkan "Unggahan kedaluwarsa".

## Menjalankan daftar lagi

Gunakan **Jalankan ulang dengan data terkini** untuk menganalisis daftar lagi dengan versi set data yang digunakan aplikasi sekarang. Tombol ini ada di halaman hasil daftar. Tombol ini juga ada di menu **Tindakan** daftar di halaman **Daftar lokasi**.

Jika set data berubah setelah proses terakhir suatu daftar, kolom **Terakhir diproses** di halaman **Daftar lokasi** menunjukkan **Data yang lebih baru tersedia**.

Untuk sakelar yang memilih data suatu proses, lihat "Memperbarui daftar" di [Daftar lokasi](02-lists.md). Membaca daftar WRI menimbulkan biaya kecil, yang ditampilkan sebelum Anda menekan **Jalankan ulang**.

Untuk menjalankan daftar lagi, lakukan langkah-langkah berikut:

1. Tekan **Jalankan ulang dengan data terkini**.
2. Baca dialog. Dialog membaca Pengaturan global. Baris status menunjukkan pengaturan yang digunakan dialog. Saat sakelar mati, baris itu menunjukkan salah satu teks berikut:

   - "Mati. Proses ini membaca Pengaturan global (tidak ada penyiapan yang digunakan)."
   - "Mati. Proses ini menggunakan Pengaturan global: (nama), dimuat (tanggal)."
   - "Mati. Proses ini menggunakan Pengaturan global: (nama), edisi hingga (asOf), dimuat (tanggal)."
   - "Mati. Proses ini menggunakan Pengaturan global: (nama), dimuat (tanggal), diubah manual sejak itu."

3. Baca set data yang berubah setelah analisis terakhir. Dialog menunjukkan "Berubah sejak (nama daftar) dijalankan:" dan satu baris untuk setiap set data yang berubah. Jika tidak ada set data yang berubah, dialog menunjukkan "Tidak ada set data yang berubah sejak (nama daftar) dijalankan.".

   **PERINGATAN:** Baca perkiraan biaya sebelum Anda melanjutkan. Proses yang membaca data dari WRI daring menimbulkan tagihan ke akun AWS Anda.

4. Pilih data untuk proses ini. Sakelar dan baris statusnya dijelaskan di "Memperbarui daftar" di [Daftar lokasi](02-lists.md).
5. Jika dialog menunjukkan "Dibaca dari WRI daring, ditagihkan ke akun AWS Anda:", baca perkiraan biaya di bawahnya. Kemudian pilih **Saya memahami bahwa proses ini ditagihkan ke akun AWS saya.**
6. Di bawah pertanyaan "Bagaimana proses baru harus diterapkan?", pilih **Perbarui daftar ini** atau **Buat salinan baru**:

   - **Perbarui daftar ini**: proses baru mengganti hasil daftar ini. Nama, catatan, dan tanggal daftar tetap.

   - **Buat salinan baru**: aplikasi membuat daftar baru dengan lokasi yang sama. Daftar lama tidak berubah, jadi Anda dapat membandingkan kedua daftar.

7. Jika Anda memilih **Buat salinan baru** dan dialog menanyakan "Pertahankan tag visualisasi", pilih atau kosongkan **Ya**. Lihat [Peta](04-maps.md) untuk tag visualisasi.
8. Tekan **Jalankan ulang**.

Jika Anda tidak ingin menjalankan daftar lagi, tekan **Batal** di dialog.

### Memantau proses ulang

Jika Anda memilih **Perbarui daftar ini**, halaman hasil menunjukkan hasil proses sebelumnya selama proses baru berlanjut. Halaman menunjukkan dua baris, misalnya:

- "Menampilkan proses sebelumnya, diproses pada 10/1/2026."

- "Memperbarui daftar ini: 57 dari 278 lokasi dianalisis."

Selama waktu ini, tombol **Jalankan ulang dengan data terkini** tidak ada di halaman. Halaman **Daftar lokasi** menunjukkan **Memperbarui** untuk daftar ini. Jika pembaruan gagal, halaman menunjukkan "Pembaruan ini tidak selesai:" dan penyebabnya. Aplikasi tetap menyimpan hasil sebelumnya.

Jika Anda memilih **Buat salinan baru**, aplikasi membuka daftar baru. Halaman menunjukkan satu baris, misalnya "Menjalankan dengan data terkini: 57 / 278 lokasi dianalisis.". Daftar baru tidak lengkap sampai proses selesai. Jika proses gagal, halaman menunjukkan "Proses ini tidak selesai:" dan penyebabnya.

**CATATAN:** Aplikasi tidak memiliki tombol yang menghentikan proses ulang.

## Aturan untuk hasil yang tidak lengkap

Aplikasi tidak menunjukkan angka untuk suatu lokasi sampai analisis lokasi tersebut selesai. Aplikasi tidak menunjukkan total untuk suatu daftar sampai analisis semua lokasinya selesai. Aturan ini mencegah hasil yang hanya merupakan sebagian dari hasil lengkap.

Aplikasi juga mencegah ekspor sampai analisis selesai. Lihat [Ekspor](05-exports.md).

Aturan ini juga berlaku untuk faktor emisi. Selama satu lokasi dalam daftar tidak menyelesaikan analisis emisi, tab **FAKTOR EMISI** tidak menunjukkan faktor untuk lokasi mana pun. Tab menunjukkan teks berikut: "Menghitung faktor emisi. Tidak ada faktor yang ditampilkan sampai semua lokasi selesai." Status setiap lokasi adalah **Memproses…**. Tombol **⬇ Unduh CSV** tab tidak tersedia sampai setiap lokasi selesai.

Label **Hasil panen diperlukan** bukan status analisis. Label ini memberi tahu Anda bahwa lokasi tidak memiliki hasil panen untuk tahun yang Anda pilih. Lihat "Kolom tab FAKTOR EMISI" di bawah.

### Label status

Jika analisis suatu lokasi belum selesai, setiap sel hasil lokasi tersebut menunjukkan label status sebagai pengganti angka. Label yang sama muncul di panel **Detail lokasi**.

| Label | Arti |
|---|---|
| **Siaga** | Aplikasi belum menganalisis lokasi ini. Misalnya, **Hentikan & simpan** menghentikan analisis sebelum lokasi ini. |
| **Diminta** | Pekerjaan untuk lokasi ini ada di antrean. |
| **Memproses…** | Aplikasi sedang mengerjakan lokasi ini sekarang. |
| **Gagal** | Analisis lokasi ini mengalami kesalahan. Lokasi tidak memiliki hasil. |
| **Usang** | Hasil peringatan lokasi ini sudah usang. Label ini hanya muncul untuk analisis peringatan. |
| **Tidak tersedia** | Aplikasi tidak dapat membaca status lokasi ini. |

### Tanda tidak lengkap untuk daftar

Jika analisis suatu daftar belum selesai, aplikasi menunjukkan tanda berikut:

- Di halaman hasil, di bawah nama daftar: sebuah catatan. Contohnya adalah "Tidak lengkap — 57 dari 278 lokasi telah dianalisis (20%)". Persentase tetap 99% atau kurang sampai daftar selesai.

- Jika aplikasi tidak dapat menghitung lokasi yang telah dianalisis, catatannya adalah "Tidak lengkap — tidak dapat memastikan berapa banyak lokasi yang telah dianalisis".

- Di halaman **Daftar lokasi**: tanda **Tidak lengkap** di sebelah nama daftar.

- Di baris **Semua lokasi** pada tabel hasil: hitungan sebagai pengganti total, misalnya "221 dari 278 tertunda".

Saat analisis daftar selesai dan beberapa lokasi mengalami kesalahan, total di baris **Semua lokasi** tidak mencakup lokasi-lokasi tersebut. Baris tersebut kemudian menunjukkan tombol informasi (ⓘ) di samping setiap total. Tekan tombol tersebut untuk membaca catatan, misalnya "Total untuk 270 dari 278 lokasi: lokasi dengan kesalahan (8) tidak disertakan." Jika semua lokasi mengalami kesalahan, baris tersebut menunjukkan "N dari M tanpa data" sebagai pengganti total. Contohnya adalah "278 dari 278 tanpa data". Lokasi-lokasi ini tidak akan berubah, karena analisisnya berhenti dengan kesalahan.

Halaman hasil menunjukkan dua baris lagi hanya setelah analisis daftar selesai:

- Data yang dibaca proses dari WRI daring. Baris ini memberikan jumlah dalam MB, jumlah permintaan, dan biaya menurut daftar harga AWS.

- Waktu pemrosesan, misalnya "Waktu pemrosesan 19 min 47 s (14:21-14:41)". Jam ditampilkan dalam zona waktu browser Anda.

## Halaman hasil

Bagian atas halaman hasil menunjukkan informasi berikut tentang daftar:

- Nama daftar dan tombol **Jalankan ulang dengan data terkini**.

- Jumlah lokasi, misalnya "278 lokasi".

- Komoditas, setelah "Komoditas:", jika daftar memilikinya.

- Tanggal proses terakhir, setelah "Analisis diperbarui:".

- Baris yang dimulai dengan "Data:". Baris ini menunjukkan profil set data dan rentang tanggal set data yang digunakan proses. Letakkan penunjuk pada baris tersebut untuk melihat satu baris untuk setiap set data. Jika proses tidak mencatat tanggal set data, baris menunjukkan "Tanggal versi data: tidak tercatat". Baris ini salah satunya:

| Baris data | Kapan |
|---|---|
| "Data: Terbaru (manifes), daftar WRI dibaca pada (tanggal)" | Pengaturan global Anda adalah Terbaru (manifes) dan proses membaca daftar WRI. |
| "Data: Terbaru (manifes) khusus untuk eksekusi ini, daftar WRI dibaca pada (tanggal). Setelan global: (nama)" | Sakelar hidup. |
| "Data: daftar WRI tersimpan pada (tanggal). Daftar WRI tidak dapat dibaca saat eksekusi dimulai, jadi eksekusi ini bukan Terbaru (manifes)." | Proses menggunakan daftar tersimpan. |
| "Data: Setelan Terbaru (manifes), dari daftar WRI tersimpan (tidak dibaca saat eksekusi dimulai)" | Proses yang dibuat sebelum perubahan ini. |
| "Data: (nama setelan)" | Pengaturan global lainnya. |

Gelembung informasi kontrol tanggal peringatan menyebut edisi peringatan dan tanggalnya, misalnya "Edisi peringatan (tanggal)".

Lihat [Pengaturan](06-settings.md) untuk profil set data dan versi set data.

### Tab

Halaman hasil memiliki satu tab untuk setiap analisis daftar:

- **PENILAIAN RISIKO PASCA-2020**: kehilangan hutan setelah 2020 dan pemicu kehilangan tutupan pohon.
- **PERINGATAN GANGGUAN TERBARU**: peringatan gangguan terbaru.
- **FAKTOR EMISI**: faktor emisi untuk tahun pelaporan.

Tab hanya muncul jika daftar memiliki analisis tersebut.

### Bilah alat

Setiap tab memiliki bilah alat di atas tabel. Bilah alat memiliki kontrol berikut:

- **HEKTAR** dan **% DARI LOKASI**: tombol-tombol ini mengatur satuan kolom kehilangan dan kolom peringatan. **HEKTAR** menunjukkan luas dalam hektare (ha), dengan dua desimal. **% DARI LOKASI** menunjukkan setiap nilai sebagai persentase bilangan bulat dari **Luas (ha)**.

- **Filter tahun kehilangan:** (hanya tab **PENILAIAN RISIKO PASCA-2020**): kontrol ini mengatur tahun-tahun yang dicakup kolom **SBTN** dan **JRC**. **Semua** memilih atau mengosongkan semua tahun. Tabel langsung berubah. Anda tidak perlu menjalankan daftar lagi. Jika Anda mengosongkan semua tahun, kolom kehilangan menunjukkan "—".

- Rentang tanggal peringatan (hanya tab **PERINGATAN GANGGUAN TERBARU**): kontrol ini mengatur tanggal-tanggal yang dicakup kolom peringatan. Kontrol ini memiliki preset **Pasca-TCL** dan **Tahun berjalan**. Tabel berubah tanpa proses baru. Lihat [Peta](04-maps.md) untuk informasi lebih lanjut tentang rentang tanggal.

- **Tahun pelaporan** (hanya tab **FAKTOR EMISI**): kontrol ini mengatur tahun faktor emisi. Tab ini tidak memiliki tombol **HEKTAR** dan tidak memiliki tombol **% DARI LOKASI**.

- **⬇ Unduh CSV**: lihat [Ekspor](05-exports.md).

- Tombol yang membuka peta semua lokasi: lihat [Peta](04-maps.md).

Beberapa judul kolom memiliki tombol informasi. Tekan tombol tersebut untuk membaca apa yang ditunjukkan kolom.

### Menggunakan tabel

- Baris pertama adalah **Semua lokasi**. Saat analisis daftar selesai, baris ini menunjukkan total setiap kolom.

- Tabel menunjukkan 50 baris di setiap halaman. Tekan **Sebelumnya** atau **Berikutnya** untuk pergi ke halaman lain. Teks di antara tombol-tombol tersebut menunjukkan nomor halaman, misalnya "Halaman 1 dari 6".

- Untuk mengurutkan tabel, tekan judul kolom. Tekan lagi untuk mengubah arah urutan. Tekan untuk ketiga kalinya untuk menghapus urutan.

- Pada awalnya, aplikasi mengurutkan tabel menurut kolom **Visualisasi**.

- Nilai kehilangan atau peringatan yang lebih dari nol memiliki warna sorotan.

- Untuk membuka panel **Detail lokasi**, tekan **DETAIL** di baris suatu lokasi.

- Untuk membuka peta suatu lokasi, tekan **PETA** di baris lokasi tersebut. Lihat [Peta](04-maps.md).

## Kolom tab PENILAIAN RISIKO PASCA-2020

Kehilangan "Pasca-2020" adalah kehilangan tutupan pohon sejak 1 Januari 2021. Secara bawaan, tahun kehilangan adalah 2021 sampai 2025.

| Kolom | Apa yang ditunjukkan | Satuan | Set data |
|---|---|---|---|
| **Urutan** | Urutan aplikasi memuat lokasi, mulai dari 1. Angka ini bukan ID lokasi. | Angka | Tidak ada |
| **Nama lokasi** | Nama lokasi. | Teks | Tidak ada |
| **Luas (ha)** | Luas lokasi yang diukur. Aplikasi menjumlahkan luas permukaan setiap piksel 10 m di dalam lokasi. | ha | Luas piksel |
| **SBTN** | Luas kehilangan tutupan pohon pada tahun kehilangan yang dipilih, di lahan yang ditunjukkan peta Lahan Alami SBTN sebagai hutan pada akhir 2020. | ha atau % | Tahun kehilangan tutupan pohon, hutan alam SBTN |
| **JRC** | Luas kehilangan tutupan pohon pada tahun kehilangan yang dipilih, di lahan yang ditunjukkan peta Tutupan Hutan Global JRC 2020 sebagai hutan pada akhir 2020. | ha atau % | Tahun kehilangan tutupan pohon, tutupan hutan global JRC 2020 |
| **Pemicu dominan** | Kelas pemicu dengan luas kehilangan tutupan pohon terbesar pada 2001–2025. | Teks dan % | Pemicu kehilangan tutupan pohon |
| Tujuh kelas pemicu | Luas kehilangan tutupan pohon untuk setiap kelas pemicu pada 2001–2025. Tekan ⊞ di judul **Pemicu dominan** untuk menunjukkan kolom-kolom ini. Tekan ⊟ untuk menyembunyikannya. | ha | Pemicu kehilangan tutupan pohon |
| **Visualisasi** | Status data peta untuk lokasi, dan sebuah tombol untuknya. Lihat [Peta](04-maps.md). | Teks | Tidak ada |

Tutupan hutan global JRC 2020 tidak membedakan hutan alam dari hutan tanaman.

**PERHATIAN:** Jangan menjumlahkan nilai **SBTN** dan **JRC**. Kedua peta hutan adalah peta yang independen. Bandingkan keduanya, tetapi jangan menggabungkannya.

**PERHATIAN:** Jangan gunakan nilai pemicu sebagai kehilangan pasca-2020. Nilai pemicu adalah untuk 2001–2025. Nilai tersebut berasal dari peta dengan resolusi sekitar 1 km. Aplikasi tidak membandingkannya dengan peta hutan. Untuk lokasi kecil, gunakan nilai tersebut hanya sebagai petunjuk.

### Nilai Pemicu dominan

Sel **Pemicu dominan** menunjukkan salah satu dari nilai berikut:

- Kelas pemicu dan persentasenya dari kehilangan, misalnya "Pertanian permanen · 64%".

- "Campuran · teratas: (kelas) (persen)%": tidak ada satu kelas pun yang lebih dari 50% kehilangan. Sel menunjukkan kelas terbesar.

- "Campuran (seri)": dua kelas atau lebih memiliki luas terbesar yang sama.

- "Tidak terdeteksi": luas kehilangan dengan pemicu kurang dari luas minimum. Secara bawaan, luas minimum adalah 0.01 ha.

Tujuh kelas pemicu adalah **Pertanian permanen**, **Komoditas keras**, **Pertanian berpindah**, **Pengelolaan hutan dan penebangan**, **Kebakaran hutan**, **Permukiman dan infrastruktur** dan **Gangguan alami lainnya**. Tekan tombol informasi suatu kelas untuk membaca definisinya.

## Kolom tab PERINGATAN GANGGUAN TERBARU

Tab ini memiliki kolom **Urutan**, **Nama lokasi**, **Luas (ha)** dan **Visualisasi**, seperti tab yang lain. Tab ini juga memiliki tiga kolom peringatan di bawah judul **Peringatan gangguan (keyakinan tinggi + tertinggi)**.

| Kolom | Apa yang ditunjukkan | Satuan | Set data |
|---|---|---|---|
| **Peringatan di hutan alam (SBTN)** | Luas peringatan dalam rentang tanggal, di lahan yang ditunjukkan peta Lahan Alami SBTN sebagai hutan. | ha atau % | Peringatan gangguan, hutan alam SBTN |
| **Peringatan di hutan JRC** | Luas peringatan dalam rentang tanggal, di lahan yang ditunjukkan peta Tutupan Hutan Global JRC 2020 sebagai hutan. | ha atau % | Peringatan gangguan, tutupan hutan global JRC 2020 |
| **Semua peringatan** | Luas semua peringatan dalam rentang tanggal, di seluruh lokasi. | ha atau % | Peringatan gangguan |

Kolom peringatan hanya mencakup peringatan dengan keyakinan tinggi dan keyakinan tertinggi. Secara bawaan, rentang tanggal dimulai pada hari setelah tahun kehilangan tutupan pohon terakhir yang tersedia. Buka kontrol tanggal peringatan: baris di dalamnya memberi tahu Anda rentangnya, misalnya "Peringatan dihitung dari 2026-01-01 hingga 2026-10-01, tanggal terakhir dalam data peringatan. Kedua tanggal disertakan.". Jika tanggal tersebut tidak dapat dikonfirmasi, baris itu menyatakannya. Jika daftar tidak mencatat asal tanggal akhirnya, tidak ada baris yang muncul. Saat Anda memilih tanggal sendiri, kedua tanggal disertakan.

## Kolom tab FAKTOR EMISI

Tab ini menunjukkan faktor emisi yang didiskon 20 tahun dari setiap lokasi, untuk satu tahun pelaporan. Tab hanya muncul jika Anda memilih **Faktor emisi (perubahan penggunaan lahan langsung)** saat membuat daftar, atau jika Anda menambahkan faktor emisi nanti. Lihat [Daftar lokasi](02-lists.md).

Tab memiliki tabel dengan satu baris untuk setiap lokasi. Di atas tabel, tab menunjukkan kontrol **Tahun pelaporan** dan baris yang memberi tahu Anda metodenya. Contohnya adalah: "Faktor emisi yang didiskon 20 tahun untuk 2025, menggunakan emisi dari 2006 sampai 2025, dalam MgCO2e per Mg produksi." Kontrol menunjukkan tahun-tahun yang memiliki hasil panen. Tahun terbaru ditampilkan, misalnya, "2025 (terbaru)".

| Kolom | Apa yang ditunjukkan | Satuan |
|---|---|---|
| **Urutan** | Urutan aplikasi memuat lokasi, mulai dari 1. | Angka |
| **Nama lokasi** | Nama lokasi. | Teks |
| **Komoditas** | Komoditas lokasi. | Teks |
| **Status** | Status faktor emisi lokasi. Lihat daftar di bawah. | Teks |
| **Total (jumlah gas)** | Jumlah faktor ketiga gas. Aplikasi menambahkan tiga nilai yang dibulatkan. Tekan ⊞ di judul untuk menunjukkan kolom-kolom gas. Tekan ⊟ untuk menyembunyikannya. | t CO2e / t |
| **CO2**, **CH4**, **N2O** | Faktor setiap gas. CH4 dan N2O dalam kesetaraan CO2. | t CO2e / t |
| **Luas (ha)** | Luas lokasi. | ha |
| **Hasil panen (kg/ha)** | Hasil panen lokasi untuk tahun yang dipilih. | kg/ha |
| **Produksi (t)** | Luas dikalikan dengan hasil panen. | t |
| **Visualisasi** | Status data peta untuk lokasi, dan sebuah tombol untuknya. Lihat [Peta](04-maps.md). | Teks |

Kolom **Status** menunjukkan salah satu dari nilai berikut:

- **Berhasil**: lokasi memiliki faktor untuk tahun yang dipilih.

- **Hasil panen diperlukan**, dengan tombol **Tambah hasil panen**: lokasi tidak memiliki hasil panen untuk tahun yang dipilih. Sel faktor kosong. Lihat "Menambahkan hasil panen" di [Daftar lokasi](02-lists.md).

- **Kesalahan**, dengan catatan: analisis lokasi mengalami kesalahan. Lokasi tidak memiliki faktor. Lihat [Masalah dan tindakan perbaikan](07-troubleshooting.md).

- **Memproses…**: analisis belum selesai. Lihat "Aturan untuk hasil yang tidak lengkap" di atas.

Beberapa sel memiliki catatan:

- "Tidak ada kehilangan tutupan pohon yang dihitung pada 2006-2025": totalnya 0, karena aplikasi tidak menghitung kehilangan tutupan pohon dalam 20 tahun. Tahun-tahunnya adalah tahun-tahun tahun pelaporan.

- Tanda ⚠ di depan total: "Di luar cakupan kehilangan tutupan pohon; hasil tidak andal". Jangan andalkan faktor ini. Lokasi di luar data kehilangan tutupan pohon untuk emisi menampilkan **Kesalahan** dengan "2003 - Tidak ada data kehilangan tutupan pohon" dan tidak ada faktor; lihat [Masalah dan tindakan perbaikan](07-troubleshooting.md). Tanda ini hanya muncul pada hasil dari versi aplikasi sebelumnya; tanda ini hilang setelah Anda menekan **Jalankan ulang dengan data terkini**.

**CATATAN:** Tab tidak menunjukkan total untuk daftar. Setiap faktor adalah untuk satu lokasi. Aplikasi tidak menambahkan faktor atau menemukan rata-rata, karena lokasi yang tumpang tindih dihitung dua kali. Tab menunjukkan teks ini di bawah tabel.

**PERHATIAN:** Jangan gunakan faktor dari tahun pelaporan yang berbeda sebagai faktor untuk tahun ini. Setiap tahun memiliki hasil panennya sendiri dan 20 tahunnya sendiri kehilangan.

Tabel memiliki kontrol pencarian, saringan, urutan, dan halaman yang sama seperti tab lainnya. Untuk membuka panel **Detail lokasi**, tekan **DETAIL**. Untuk membuka peta lokasi, tekan **PETA**. Lihat [Peta](04-maps.md).

### Bagaimana aplikasi menghitung faktor

Tekan tautan **Cara faktor ini dihitung** di bawah tabel untuk membaca metodenya di panel. Berikut adalah aturan-aturannya:

- Aplikasi hanya menghitung kehilangan tutupan pohon yang memenuhi syarat untuk emisi. Aplikasi memperlakukan semua kehilangan ini sebagai deforestasi. Faktor untuk tanaman, satu lokasi pada satu waktu. Faktor ini bukan untuk produk hewan, pulp dan kertas, atau wilayah bersumber.

- Emisi adalah emisi kotor. Aplikasi tidak mengurangi pertumbuhan kembali.

- Aplikasi membobot kehilangan 20 tahun yang berakhir di tahun pelaporan. Kehilangan di tahun pelaporan memiliki bobot 0,0975. Setiap tahun sebelumnya memiliki bobot yang 0,005 lebih sedikit. Kehilangan 19 tahun sebelumnya memiliki bobot 0,0025. Bobot-bobot dijumlahkan menjadi 1.

- Produksi adalah luas dikalikan dengan hasil panen. Anda memberikan hasil panen dalam kg/ha untuk setiap lokasi.

- CH4 dan N2O dalam kesetaraan CO2 (nilai 100 tahun). Jadi aplikasi dapat menambahkan ketiga gas tersebut.

- Aplikasi membulatkan setiap faktor menjadi empat desimal. Satuannya adalah MgCO2e per Mg produksi (t CO2e / t).

## Tanda rekonsiliasi luas

Untuk beberapa lokasi, aplikasi mengetahui luas yang Anda minta. Contohnya adalah lokasi titik dengan jari-jari, atau cincin di sekitar titik. Aplikasi membandingkan **Luas (ha)** yang diukur dengan luas yang diminta.

Jika selisihnya lebih dari suatu batas, aplikasi menunjukkan tanda di sebelah luas yang diukur. Contoh tanda tersebut adalah "ⓘ Tidak sesuai dengan ukuran yang diminta (−12.5%)". Persentase tersebut adalah selisih antara luas yang diukur dan luas yang diminta. Secara bawaan, batasnya adalah 10%.

Tanda muncul di kolom **Luas (ha)** pada kedua tab dan di sebelah "Luas total:" di panel **Detail lokasi**. Aplikasi tidak mengubah nilai yang diukur. Tanda hanya memberi tahu Anda bahwa nilai tersebut berbeda dari ukuran yang diminta.

**PERHATIAN:** Jika suatu lokasi memiliki tanda ini, periksa lokasi tersebut sebelum Anda menggunakan hasilnya. Luas yang diukur adalah luas yang dianalisis aplikasi. Semua nilai persentase menggunakan luas yang diukur ini.

Lokasi dengan batas poligon tidak memiliki luas yang diminta. Jadi, lokasi tersebut tidak pernah memiliki tanda ini.

## Panel Detail lokasi

Untuk membuka panel **Detail lokasi**, tekan **DETAIL** di baris suatu lokasi. Untuk menutupnya, tekan **×**.

### Kepala panel

Kepala panel memiliki **⬇ Unduh CSV** dan **Unduh PDF**. Jika daftar memiliki faktor emisi, **Unduh PDF** dapat membuka menu laporan. Lihat [Ekspor](05-exports.md).

Jika analisis lokasi belum selesai, Anda tidak dapat menekan tombol-tombol ini. Kepala panel kemudian menunjukkan label status di sebelah tombol-tombol tersebut, misalnya **Memproses…**.

### Bagian-bagian panel

Panel memiliki bagian berikut, dari atas ke bawah:

1. **Peta.** Bagian ini menunjukkan batas lokasi. Bagian ini muncul saat analisis pasca-2020 lokasi tersebut selesai. Jika Anda membuka panel dari tab **FAKTOR EMISI**, peta menunjukkan lapisan **Jendela piksel tinjauan balik FE**. Dalam hal ini, peta juga muncul saat hanya analisis emisi lokasi tersebut yang selesai. Lihat [Peta](04-maps.md).
2. **Lokasi.** Judulnya adalah nama lokasi. Di bawahnya, "Luas total:" menunjukkan **Luas (ha)** dan, jika perlu, tanda rekonsiliasi luas. Anda dapat mengubah **Nama** dan **Catatan** di sini. Tekan **Simpan** untuk menyimpan perubahan. Nama tidak boleh kosong.
3. **Kehilangan Hutan Pasca-2020**. Diagram batang menunjukkan kehilangan di setiap tahun, dengan satu batang untuk **SBTN** dan satu batang untuk **JRC**. Tabel di bawah diagram memiliki baris **Kehilangan SBTN dalam ha** dan **Kehilangan JRC dalam ha**. Kolom **Semua tahun** menunjukkan total. Setiap tahun memiliki kolomnya sendiri. Setiap nilai menunjukkan luas dalam ha dan persentasenya dari luas total. Jika tidak ada kehilangan, bagian ini menunjukkan "Tidak ada kehilangan pasca-2020 yang tercatat.".
4. **Peringatan gangguan terbaru**. Bagian ini hanya muncul jika daftar memiliki analisis peringatan. Baris "Jendela peringatan:" menunjukkan tanggal mulai dan tanggal akhir. Tiga batang menunjukkan **Peringatan di hutan alam (SBTN)**, **Peringatan di hutan JRC** dan **Semua peringatan**, dalam ha dan sebagai persentase dari luas total. Jika tidak ada peringatan, bagian ini menunjukkan "Tidak terdeteksi".
5. **Pemicu Kehilangan Tutupan Pohon 2001–2025**. Tekan ⊞ untuk menunjukkan diagram lingkaran kelas-kelas pemicu. Legenda membagi kelas menjadi dua kelompok: "Pemicu gangguan sementara" dan "Pemicu deforestasi". Setiap kelas menunjukkan luasnya dalam ha dan persentasenya dari luas total. Di bawah diagram, "Pemicu dominan:" menunjukkan pemicu dominan. Jika tidak ada data pemicu, bagian ini menunjukkan "Atribusi pemicu tidak tersedia.".

6. **Faktor emisi (perubahan penggunaan lahan langsung)**. Bagian ini hanya muncul jika daftar memiliki faktor emisi. Bagian ini mengikuti bagian pemicu. Baris satuan menunjukkan "t CO2e / t". Tabel memiliki satu baris untuk setiap tahun pelaporan. Kolom adalah **Tahun pelaporan**, **Total (jumlah gas)**, **CO2**, **CH4** dan **N2O**. Tahun terbaru ditampilkan, misalnya, "2025 (terbaru)". Tahun tanpa hasil panen menunjukkan "Hasil panen diperlukan" sebagai pengganti angka. Lokasi di luar data kehilangan tutupan pohon untuk emisi menampilkan **Kesalahan** dengan "2003 - Tidak ada data kehilangan tutupan pohon" dan tidak ada faktor. Di bawah tabel, baris memberi tahu Anda setiap tahun yang memiliki catatan "Di luar cakupan kehilangan tutupan pohon; hasil tidak andal"; catatan ini hanya muncul pada hasil dari versi aplikasi sebelumnya dan hilang setelah Anda menekan **Jalankan ulang dengan data terkini**. Saat analisis emisi belum selesai, bagian menunjukkan **Memproses…**.

### Saat bagian-bagian menunjukkan hasil

Setiap bagian yang memiliki hasil menunjukkan hasil tersebut hanya saat analisisnya selesai. Sampai saat itu, bagian tersebut menunjukkan label status sebagai gantinya, misalnya **Memproses…** atau **Gagal**.

- Analisis pasca-2020 mengendalikan peta, bagian **Kehilangan Hutan Pasca-2020** dan bagian **Pemicu Kehilangan Tutupan Pohon 2001–2025**. Di panel dari tab **FAKTOR EMISI**, analisis emisi juga dapat menunjukkan peta.
- Analisis peringatan mengendalikan bagian **Peringatan gangguan terbaru**.
- Analisis emisi mengendalikan bagian **Faktor emisi (perubahan penggunaan lahan langsung)**.

Jadi, satu bagian dapat menunjukkan hasil sementara bagian lain menunjukkan label status.

## Sumber data dan lisensi

Bagian bawah setiap halaman memiliki teks **Sumber data dan lisensi**. Tekan teks tersebut untuk membuka panel. Tekan lagi untuk menutup panel.

Panel memberi tahu Anda fakta berikut:

- LUC Analytics adalah proyek sumber terbuka yang independen. LUC Analytics bukan produk World Resources Institute (WRI).

- WRI adalah sumber set data. Panel memiliki tautan ke halaman WRI Data Explorer untuk set data tersebut.

- Setiap orang yang menerima skema Peminta membayar (Requester Pays di AWS) dapat membaca bucket WRI. Setiap permintaan dan setiap byte yang ditransfer aplikasi menimbulkan tagihan ke akun AWS Anda.

- Setiap ekspor CSV dan setiap laporan PDF berisi kutipan yang ada di panel. Kutipan tersebut mencakup tanggal aplikasi membaca data.

Di bawah judul **Cara mengutip data**, panel menunjukkan baris-baris kutipan. Baris pertama adalah kutipan Global Nature Watch. Kemudian setiap set data memiliki satu baris atau lebih dengan namanya, lisensinya, dan kutipannya. Tautan terakhir adalah "Ketentuan Penggunaan Khusus WRI untuk GNW Self-Hosted Monitoring".

Lisensi set data adalah:

| Set data | Lisensi |
|---|---|
| Kehilangan tutupan pohon | CC BY 4.0 |
| Pemicu dominan hilangnya hutan | CC BY 4.0 |
| Hutan alam SBTN | CC BY 4.0 |
| Tutupan hutan global JRC 2020 | Gratis, tanpa batasan penggunaan (Regulasi Copernicus dari Komisi Eropa) |
| Peringatan gangguan terpadu global | CC BY 4.0 |

**CATATAN:** Jika Anda membagikan hasil dari aplikasi, Anda harus memberikan kutipan data seperti yang ditunjukkan panel. Anda tidak boleh memberi tahu orang lain bahwa WRI menyetujui Anda atau penggunaan data oleh Anda.

Jika aplikasi tidak dapat mendapatkan baris-baris kutipan, panel menunjukkan "Sumber data tidak dapat dimuat. Lihat DATA-ATTRIBUTION.md di repositori proyek.".
