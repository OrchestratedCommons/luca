<!-- SPDX-License-Identifier: Apache-2.0 -->

# Ekspor

Halaman ini memberi tahu Anda cara mengeluarkan data dan laporan dari LUC Analytics (LUCA), dan kapan setiap ekspor tidak tersedia.

Di halaman ini, kontrol atau label aplikasi ditulis dengan huruf **tebal**. Pesan aplikasi ditulis di dalam "tanda petik ganda".

## Ringkasan ekspor

| Ekspor | Lokasi kontrol | Format | Nama file |
| --- | --- | --- | --- |
| Hasil daftar, pasca-2020 | Menu **⋯** daftar di halaman daftar, item **Ekspor** | CSV | `<list name> - post2020.csv` |
| Hasil daftar, pasca-2020 | Tab **PENILAIAN RISIKO PASCA-2020** suatu daftar, tombol **⬇ Unduh CSV** | CSV | `<list name> - post2020.csv` |
| Hasil daftar, peringatan | Tab **PERINGATAN GANGGUAN TERBARU** suatu daftar, tombol **⬇ Unduh CSV** | CSV | `<list name> - alerts.csv` |
| Hasil daftar, faktor emisi | Menu **⋯** daftar di halaman daftar, item **Unduh faktor emisi (CSV)** | CSV | `<list name> - ef.csv` |
| Hasil daftar, faktor emisi | Tab **FAKTOR EMISI** suatu daftar, tombol **⬇ Unduh CSV** | CSV | `<list name> - ef-<year>.csv` |
| Satu lokasi | Panel **Detail lokasi**, tombol **⬇ Unduh CSV** | CSV | `<list name> - location <id> detail.csv` |
| Laporan satu lokasi | Panel **Detail lokasi**, tombol **Unduh PDF** | PDF | `location-<id>-report.pdf`, `location-<id>-post2020-alerts-report.pdf` atau `location-<id>-ef-report.pdf` |
| Data yang digunakan | Disertakan dengan setiap ekspor CSV, sebagai file kedua | CSV | `<CSV name>.data-used.csv` |
| Konfigurasi peta | Peta, panel **Konfigurasi**, tombol **Unduh salinan** | `.mpky` (JSON) | Nama konfigurasi, misalnya `mapkey_0001.mpky` |

Jika nama daftar tidak menghasilkan nama file yang dapat digunakan, aplikasi menggunakan ID daftar, misalnya `list-<list id>-post2020.csv` atau `location-<id>-detail.csv`. Aplikasi mengganti karakter yang tidak diizinkan Windows, macOS, atau Linux dalam nama file.

## Saat ekspor tersedia

Browser dan server masing-masing melakukan pemeriksaan sebelum ekspor. Kedua pemeriksaan menggunakan aturan yang sama:

- Ekspor seluruh daftar hanya tersedia saat analisis daftar lengkap.

- Ekspor satu lokasi hanya tersedia saat analisis lokasi tersebut selesai.

| Ekspor | Kondisi yang diperlukan |
| --- | --- |
| CSV daftar dan file data yang digunakan (**Ekspor** dan kedua tombol **⬇ Unduh CSV**) | Status daftar lengkap. Sebelum itu, keterangan alat menunjukkan "Ekspor CSV tersedia setelah analisis daftar ini selesai." |
| CSV lokasi dan file data yang digunakan | Setiap analisis daftar selesai untuk lokasi tersebut. |
| CSV faktor emisi dan file data yang digunakan (item menu **Unduh faktor emisi (CSV)** dan tombol tab **FAKTOR EMISI**) | Status daftar lengkap, dan tidak ada lokasi dalam daftar yang masih memproses faktor emisinya. Sebelum itu, tombol tidak tersedia dan keterangan alat menunjukkan teks yang sama. |
| PDF lokasi | Analisis pasca-2020 lokasi tersebut selesai. Peta juga harus siap untuk ditangkap. Jika daftar memiliki faktor emisi, analisis emisi lokasi tersebut juga harus selesai untuk laporan yang berisi faktor emisi. Sebelum itu, item menu **Satu laporan - semua analisis** dan **Laporan FE** tidak tersedia. Di panel dari tab **FAKTOR EMISI**, Anda juga dapat memperoleh laporan FE saat hanya analisis emisi yang selesai. |

Berikut adalah hasil pemeriksaan:

- Anda tidak dapat mengekspor CSV daftar yang tidak lengkap. Daftar dengan label **Tidak lengkap** (misalnya, setelah **Hentikan & simpan**) tetap dalam kondisi ini. Untuk daftar seperti itu, ekspor setiap lokasi yang sudah selesai.

- Anda dapat mengunduh CSV atau PDF lokasi yang sudah selesai. Lokasi lain dalam daftar tidak harus selesai.

- PDF lokasi dalam daftar yang tidak lengkap memiliki catatan, misalnya "Laporan dibuat dari daftar yang dianalisis sebagian — 40/50 lokasi dianalisis (80%)". Jika aplikasi tidak dapat menghitung lokasi, catatannya adalah "Laporan dibuat dari daftar yang dianalisis sebagian — jumlah lokasi yang dianalisis tidak dapat dikonfirmasi".

- Aplikasi tidak menulis nol sebagai pengganti nilai yang tidak dihitungnya. Tidak ada cara untuk melewati pemeriksaan ini.

Jika server menolak ekspor, aplikasi menunjukkan salah satu dari pesan berikut:

- "Ekspor tidak tersedia — belum ada lokasi pada daftar ini yang dianalisis, jadi tidak ada yang bisa diekspor."

- "Ekspor CSV tersedia setelah analisis daftar ini selesai."

- "Ekspor tidak tersedia — analisis untuk lokasi ini belum selesai. Ekspor akan tersedia setelah semua analisisnya selesai."

- "Ekspor PDF tidak tersedia — belum ada lokasi yang dianalisis untuk daftar ini."

Untuk informasi lebih lanjut tentang status analisis, lihat [03-analysis-and-results.md](03-analysis-and-results.md).

## Mengekspor hasil daftar sebagai CSV

Anda dapat memulai ekspor pasca-2020 dari halaman daftar atau dari daftar. Kedua kontrol memberikan file yang sama.

Dari halaman daftar:

1. Pergi ke halaman daftar (**Daftar**).
2. Di baris daftar, tekan **⋯**.
3. Pilih **Ekspor**.

Dari daftar:

1. Buka daftar.
2. Pilih tab **PENILAIAN RISIKO PASCA-2020** atau tab **PERINGATAN GANGGUAN TERBARU**.
3. Jika Anda menggunakan tab peringatan, atur tanggal peringatan pada chip tanggal **Peringatan**. CSV menggunakan tanggal yang sama.
4. Tekan **⬇ Unduh CSV**.

Browser mengunduh dua file: CSV dan file data yang digunakan. Untuk file data yang digunakan, lihat "File data yang digunakan" di bawah.

### Isi CSV pasca-2020

CSV memiliki satu baris untuk setiap lokasi. Kolomnya adalah:

- Identitas lokasi: `location_id`, `location_name`, `load_order`, `status`, `centroid_lat`, `centroid_lon`.

- Tanggal analisis dan versi set data: `post2020_analysis_date`, `post2020_dataset_version`.

- Luas dalam hektare: `total_area_ha`, `sbtn_area_ha`, `jrc_area_ha`, dan penanda `sbtn_flag` dan `jrc_flag`.

- Kehilangan setelah 2020 untuk setiap peta hutan: `sbtn_loss_ha_post2020`, `jrc_loss_ha_post2020`. Ada juga satu kolom untuk setiap tahun kehilangan, misalnya `sbtn_loss_ha_2021`.

- Pemicu kehilangan tutupan pohon: satu kolom `driver_<name>_ha` untuk setiap pemicu. Kemudian `dominant_driver`, `dominant_share`, `dominant_is_mixed` dan `dominant_is_none`.

- Kesalahan: `error_code`, `error_number`, dan `explanation`. Nomor di `error_number` adalah nomor standar kesalahan itu, dan penjelasannya dimulai dengan nomor tersebut, dalam bahasa ekspor. Untuk arti setiap nomor dan tindakan yang memperbaikinya, lihat [07-troubleshooting.md](07-troubleshooting.md#kode-kesalahan), bagian "Kode kesalahan".

- Status: `finished_state`, `list_status`, `list_locations_computed`, `list_locations_total`.

Kolom lahan masyarakat adat (`indig_area`) yang ditambahkan skrip WRI untuk pengguna yang memiliki akses
ke data privat WRI tidak disediakan.

### Isi CSV faktor emisi

CSV faktor emisi memiliki satu baris untuk setiap lokasi, untuk satu tahun pelaporan. Item menu memberikan tahun terbaru. Tombol tab **FAKTOR EMISI** memberikan tahun yang Anda pilih di **Tahun pelaporan**. File memiliki kolom identitas, kesalahan, dan status yang sama dengan CSV pasca-2020. File ini juga memiliki kolom berikut:

- Tanggal analisis dan versi set data: `ef_analysis_date`, `ef_dataset_version`.

- Luas dalam hektare: `total_area_ha`.

- Tahun dan tanaman: `reporting_year`, `commodity`, `commodity_code`.

- Hasil panen dan produksi: `yield_kg_ha`, `production_Mg`.

- Faktor-faktor: `ef_total_MgCO2e_per_Mg_production`, `ef_co2_MgCO2e_per_Mg_production`, `ef_ch4_MgCO2e_per_Mg_production` dan `ef_n2o_MgCO2e_per_Mg_production`.

Lokasi tanpa hasil panen memiliki sel kosong untuk produksi dan faktor-faktor. Kolom `explanation`-nya mengatakan, misalnya: "Tidak ada hasil panen untuk 2025: tambahkan satu untuk menghitung faktor emisi." File tidak memiliki baris untuk total daftar. Setiap faktor adalah untuk satu lokasi.

### Isi CSV peringatan

CSV peringatan memiliki satu baris untuk setiap lokasi. CSV ini memiliki kolom identitas, luas, kesalahan, dan status yang sama dengan CSV pasca-2020. CSV ini juga memiliki kolom berikut: `alerts_analysis_date`, `alerts_dataset_version`, `alert_area_ha`, `alert_sbtn_area_ha`, `alert_jrc_area_ha`, `window_start` dan `window_end`. Kedua kolom jendela menunjukkan tanggal peringatan yang dihitung file.

## Mengekspor satu lokasi sebagai CSV

1. Buka daftar.
2. Di baris lokasi, tekan **DETAIL**. Panel **Detail lokasi** terbuka.
3. Tekan **⬇ Unduh CSV**.

CSV memiliki satu baris. CSV ini berisi kolom identitas, luas, kehilangan, dan pemicu dari CSV pasca-2020, dan kolom peringatan dari CSV peringatan. CSV ini juga berisi kolom `annotation`, yaitu catatan Anda tentang lokasi tersebut. Jika daftar memiliki faktor emisi, CSV juga memiliki kolom `ef_total_area_ha`. Untuk setiap tahun pelaporan, CSV memiliki kolom `yield_kg_ha_<year>`, `production_Mg_<year>`, `ef_total_MgCO2e_per_Mg_production_<year>` dan tiga kolom gas untuk tahun tersebut. Browser juga mengunduh file data yang digunakan untuk lokasi tersebut.

## Mengunduh laporan PDF satu lokasi

1. Buka daftar.
2. Di baris lokasi, tekan **DETAIL**.
3. Tunggu sampai peta di panel **Detail lokasi** selesai digambar.
4. Tekan **Unduh PDF**.
5. Jika daftar memiliki faktor emisi, sebuah menu terbuka. Tekan salah satu item berikut:
   - **Satu laporan - semua analisis**: satu PDF dengan semua analisis lokasi (`location-<id>-report.pdf`).
   - **Laporan Pasca-2020 & Peringatan**: hanya bagian pasca-2020 dan peringatan (`location-<id>-post2020-alerts-report.pdf`).
   - **Laporan FE**: hanya faktor emisi (`location-<id>-ef-report.pdf`).

Jika analisis emisi lokasi belum selesai, **Satu laporan - semua analisis** dan **Laporan FE** tidak tersedia. Jika Anda membuka panel dari tab **FAKTOR EMISI** dan hanya analisis emisi yang selesai, **Unduh PDF** membuat laporan FE.

Saat aplikasi membuat PDF, peta menunjukkan "Menyiapkan laporan...". Sebelum aplikasi membuat PDF, aplikasi menunggu ubin peta dasar dan lapisan analisis. Jika keduanya belum siap, aplikasi tidak membuat file. Aplikasi menunjukkan pesan yang memberi tahu Anda penyebabnya. Misalnya: "Ekspor PDF tidak tersedia — masih menunggu: ubin peta dasar selesai dimuat (6 dari 9 dimuat). Harap tunggu dan coba lagi." Jika analisis emisi belum selesai, pesannya adalah "Faktor emisi masih diproses untuk lokasi ini."

PDF berorientasi lanskap. Laporan semua analisis berisi item berikut:

1. Judul: nama dan ID lokasi.
2. Catatan, hanya jika daftar tidak lengkap. Catatan memberikan jumlah lokasi yang sudah selesai. Lihat "Saat ekspor tersedia" di atas.
3. Dua gambar peta: "Batas pada peta dasar" dan "Batas + lapisan analisis aktif pada peta dasar".
4. "Pengaturan lapisan yang digunakan untuk gambar ini". Bagian ini memberikan warna dan opasitas setiap lapisan, tahun kehilangan, tanggal peringatan, dan resolusi peta.
5. Detail lokasi: nama, luas, dan catatan Anda.
6. Tabel kehilangan hutan untuk setiap tahun, untuk peta hutan SBTN dan peta hutan JRC.
7. Peringatan, jika daftar memiliki analisis peringatan.
8. Pemicu kehilangan tutupan pohon, sebagai diagram lingkaran dengan legenda. Jika tidak ada data pemicu, PDF menyatakannya.
9. Faktor emisi, hanya jika daftar memiliki faktor emisi. Sebelum halaman ini, satu halaman menunjukkan dua gambar peta grup peta **FE**, dengan lapisan **Jendela piksel tinjauan balik FE** dan legendanya. Judulnya adalah "Faktor emisi (perubahan penggunaan lahan langsung)". Baris satuan menunjukkan "t CO2e / t". Tabel menunjukkan satu baris untuk setiap tahun pelaporan, dengan kolom **Tahun pelaporan**, **Total (jumlah gas)**, CO2, CH4 dan N2O. Satu baris memberikan nama, komoditas, luas, hasil panen, dan produksi tahun terbaru. Catatan memberi tahu Anda metodenya. Tahun tanpa hasil panen menunjukkan "Hasil panen diperlukan" sebagai pengganti angka.
10. "Data yang digunakan": set data dan versinya. Jika laporan memiliki faktor emisi, bagian "Data yang digunakan" kedua memberikan set data analisis emisi.
11. "Cara mengutip data": teks atribusi.

**Laporan Pasca-2020 & Peringatan** berisi item 1 sampai 8, 10 dan 11, tanpa faktor emisi.

**Laporan FE** berisi item berikut:

1. Judul: nama dan ID lokasi, dan catatan jika daftar tidak lengkap.
2. Dua gambar peta grup peta **FE** dan legenda lapisan **Jendela piksel tinjauan balik FE**.
3. Faktor emisi, seperti pada item 9 di atas.
4. "Data yang digunakan": hanya set data analisis emisi.
5. "Cara mengutip data": teks atribusi.

Laporan FE tidak memiliki detail lokasi, kehilangan hutan, peringatan, dan pemicu.

**CATATAN:** Gambar peta dapat lebih besar daripada di layar. Kemudian PDF memberi tahu Anda skalanya, misalnya "Panel peta diskalakan ×2.00 dari resolusi layar untuk laporan ini."

Untuk kontrol peta yang mengubah gambar, lihat [04-maps.md](04-maps.md).

## File data yang digunakan

Setiap ekspor CSV disertai file kedua. Namanya adalah nama CSV dengan `.data-used.csv` sebagai pengganti `.csv`. File ini berisi satu baris untuk setiap set data sumber, dengan kolom berikut: `dataset`, `version_id`, `date`, `date_kind`, `local_or_s3`, `profile`, `currency_at_run`, `hash`, `location`.

File data yang digunakan ditulis dengan cara yang sama seperti CSV yang disertainya: UTF-8 dengan tanda urutan byte, baris-baris diakhiri dengan CR LF, dan pemisahnya adalah pemisah yang digunakan CSV (`;` dalam bentuk titik koma). Baca file ini dengan `encoding="utf-8-sig"` (atau `utf-8-sig` di pandas) agar tanda tersebut tidak menjadi bagian dari nama kolom pertama.

Jika analisis berjalan sebelum aplikasi mencatat vintase (tanggal set data dan profil), file tetap memiliki satu baris untuk setiap set data sumber, dengan versi, tanggal, jenis tanggal, lokal atau S3, hash, dan lokasi yang dicatat proses tersebut. Jika proses tidak mencatat tanggal, baris menyatakan `tanggal tidak tercatat`; kolom profil menyatakan `tidak ada`.

File data yang digunakan dari CSV faktor emisi hanya menyebutkan set data yang dibaca analisis emisi: `pixel_area`, `filtered_tcl_year`, `emis_co2`, `emis_ch4` dan `emis_n2o`. File ini tidak menyebutkan Hutan alam SBTN dan Tutupan hutan global JRC 2020.

File memiliki satu baris dengan teks `vintase tidak tercatat` hanya saat proses tidak mencatat set data sama sekali (misalnya daftar demo).

CSV dapat terunduh sementara file data yang digunakan tidak terunduh. Kemudian aplikasi menunjukkan "CSV berhasil diunduh, tetapi berkas pendamping "Data yang digunakan" (tanggal set data sumber) tidak dapat diunduh." Tekan tombol lagi untuk mendapatkan kedua file.

## Format file CSV

- Teksnya UTF-8 dengan tanda urutan byte (BOM). Baris-baris diakhiri dengan CR LF.

- Baris pertama adalah header yang dapat dibaca mesin (lihat "Membaca file ini dalam kode" di bawah). Setelahnya ada baris-baris atribusi. Baris judul tabel ada setelah baris-baris tersebut.

- Baris-baris atribusi adalah baris komentar: setiap baris dimulai dengan `# `. Setiap baris ditulis sebagai SATU sel yang diapit tanda petik, dalam kedua bentuk tabel dan untuk setiap baris, bahkan baris yang tidak berisi pemisah. Dengan demikian, lembar kerja menyimpan setiap baris di kolom A, dan program yang membaca file dengan salah satu pemisah tetap mendapat satu bidang untuk setiap baris komentar. Kutipan berisi koma (daftar penulis), dan tanpa tanda petik, lembar kerja akan memecahnya menjadi banyak sel di atas tabel. Teks kutipan itu sendiri tidak berubah. Hierarki ditunjukkan dengan indentasi: set data adalah baris judul dengan nama dan lisensinya, dan kutipannya mengikuti dengan dua spasi di depan (nama komponen dan kutipannya berada di baris yang sama, misalnya `#   GLAD-L: Hansen, M.C., ...`).

- Angka tidak memiliki pemisah ribuan. Luas memiliki paling banyak 4 tempat desimal.

- Sel kosong saat aplikasi tidak memiliki nilai untuknya, misalnya lokasi dengan kesalahan. Aplikasi tidak menulis nol sebagai pengganti nilai yang tidak dihitungnya.

**CATATAN:** Jika sel teks dimulai dengan `=`, `+`, `-`, `@` atau tab, aplikasi meletakkan `'` sebelum teks. Dengan demikian, program lembar kerja tidak membaca teks tersebut sebagai rumus.

### Koma atau titik koma

Lembar kerja di wilayah yang menulis koma desimal (misalnya pt-BR, es-CO atau fr) mengharapkan `;` di antara nilai dan `,` di dalam angka. Aplikasi menulis dua bentuk dari tabel yang sama:

| Bentuk | Pemisah | Tanda desimal | Contoh |
| --- | --- | --- | --- |
| Koma (bawaan) | `,` | `.` | `3043.26` |
| Titik koma | `;` | `,` | `3043,26` |

Di **Pengaturan**, di **CSV untuk lembar kerja**, pilih **Otomatis**, **Koma + titik desimal** atau **Titik koma + koma desimal**. **Otomatis** mengikuti lokal browser Anda, bukan bahasa aplikasi: browser yang diatur ke wilayah dengan koma desimal mendapat bentuk titik koma, dan browser yang diatur ke Meksiko (titik desimal) tetap mendapat bentuk koma.

Header mesin setiap file menyatakan bentuk yang digunakan file, sehingga program tidak perlu mengetahuinya. Perintah `luc-analytics export --csv-format semicolon` menulis bentuk titik koma, dan API menerima `?csv_format=semicolon` pada ketiga rute ekspor.

### Kolom versi set data

Kolom `post2020_dataset_version`, `alerts_dataset_version` dan `ef_dataset_version` berisi cap singkat, misalnya:

```
recorded=2026-10-20T05:36:26Z | data-used: tcl_year=v5 | jrc_area=v4
```

Setiap pasangan `<dataset>=<version_id>` menyebutkan tepat satu baris file data yang digunakan yang disertakan dengan ekspor (lihat "File data yang digunakan" di atas): cocokkan pasangan tersebut dengan kolom `dataset` dan `version_id` file itu. Pernyataan lengkap — tanggal, jenis tanggal, lokal atau S3, profil, kebaruan pada saat proses, hash, dan lokasi — hanya ada di file data yang digunakan, sehingga teks yang sama tidak diulang di setiap baris tabel. Cap di `ef_dataset_version` hanya menyebutkan set data analisis emisi.

Proses yang dicatat aplikasi sebelum vintase disimpan menulis cap yang sama, tanpa apa pun setelah `recorded=`:

```
recorded= | data-used: tcl_year=v5 | jrc_area=v4
```

Versi, tanggal, jenis tanggal, lokal atau S3, hash, dan lokasi proses tersebut ada di baris-baris file data yang digunakan, seperti dijelaskan di atas.

## Membaca file ini dalam kode

Jangan memberi tahu program Anda untuk melewati baris yang dimulai dengan `#`. Tanda petik ada di awal baris-baris tersebut, sehingga pembaca yang mencari `#` di awal (misalnya `pandas.read_csv(..., comment="#")`) tidak melewatinya dan membaca kutipan sebagai baris data.

Sebagai gantinya, bacalah baris pertama. Baris ini adalah baris komentar yang ditulis sebagai satu sel yang diapit tanda petik, dan baris ini memberikan jumlah baris yang harus dilewati serta pemisah dan tanda desimal file:

```
# luc-analytics-csv | format=1 | preamble=12 | delimiter=',' | decimal='.' | lang=en
```

`preamble` menghitung baris awal yang harus dilewati, termasuk baris header ini. Jadi header kolom adalah baris pertama setelah baris-baris yang dilewati. Nilainya bergantung pada analisis: lebih banyak set data (dan lebih banyak komponen peringatan) menambah baris.

Nilai-nilai dipisahkan oleh ` | `, dan `delimiter` serta `decimal` diapit tanda petik karena nilainya sendiri adalah tanda baca. File yang diekspor oleh rilis sebelumnya memiliki kunci yang sama yang dipisahkan oleh spasi dan tanpa tanda petik; potongan kode di bawah membaca bentuk baru (pembaca milik aplikasi, `csv_format.read_export`, membaca keduanya).

Dengan modul `csv` Python:

```python
import csv

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }
    for _ in range(int(fields["preamble"]) - 1):
        f.readline()
    rows = list(csv.reader(f, delimiter=fields["delimiter"]))
```

Dengan pandas:

```python
import pandas as pd

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }

df = pd.read_csv(
    path,
    encoding="utf-8-sig",
    sep=fields["delimiter"],
    decimal=fields["decimal"],
    skiprows=int(fields["preamble"]),
)
```

Di kedua potongan kode, `path` adalah jalur file CSV. `fields["delimiter"]` dan `fields["decimal"]` adalah dua nilai yang dinyatakan file, sehingga kode yang sama membaca bentuk koma dan bentuk titik koma.

## Atribusi dan lisensi

"Ketentuan Penggunaan Khusus WRI untuk GNW Self-Hosted Monitoring" berlaku untuk data. Anda harus memberikan atribusi data saat Anda membagikan hasil. Anda tidak boleh menyiratkan bahwa WRI mendukung, mensponsori, mengesahkan, atau menyetujui Anda atau penggunaan data oleh Anda.

Aplikasi menambahkan teks atribusi ke setiap ekspor CSV dan ke setiap laporan PDF. Teks atribusi ditulis dalam bahasa yang Anda pilih di aplikasi. Teks ini memiliki bagian berikut:

1. Kutipan GNW, dengan tanggal akses: "Global Nature Watch. [tahun]. World Resources Institute. Diakses pada [tanggal]." Tanggal akses adalah tanggal proses terakhir daftar selesai.
2. Kutipan setiap set data yang digunakan ekspor, dengan lisensinya.
3. "Dihitung dengan LUC Analytics, sebuah proyek independen, menggunakan metode yang diadaptasi dari skrip yang dipublikasikan WRI (post2020.py, GNW Self-Hosted Monitoring). WRI tidak mendukung proyek ini maupun hasilnya."
4. "Penggunaan data ini tunduk pada Ketentuan Penggunaan Khusus WRI untuk GNW Self-Hosted Monitoring: https://www.wri.org/about/legal/gnw-shm-tos"

Set data di setiap ekspor adalah:

| Ekspor | Set data |
| --- | --- |
| CSV pasca-2020 | Kehilangan tutupan pohon, Hutan alam SBTN, Tutupan hutan global JRC 2020, Pemicu dominan hilangnya hutan |
| CSV peringatan | Peringatan gangguan terpadu global, Hutan alam SBTN, Tutupan hutan global JRC 2020 |
| CSV faktor emisi | Kehilangan tutupan pohon, Emisi kotor (model aliran karbon hutan) |
| CSV lokasi dan PDF lokasi | Kelima set data di atas. Untuk daftar yang memiliki faktor emisi, juga Emisi kotor (model aliran karbon hutan). |
| Laporan FE (PDF) | Kehilangan tutupan pohon, Emisi kotor (model aliran karbon hutan) |

Lisensinya adalah:

| Lisensi | Set data |
| --- | --- |
| CC BY 4.0 | Kehilangan tutupan pohon, Hutan alam SBTN, Pemicu dominan hilangnya hutan, Peringatan gangguan terpadu global, Emisi kotor (model aliran karbon hutan) |
| Gratis, tanpa batasan penggunaan (Regulasi Copernicus dari Komisi Eropa) | Tutupan hutan global JRC 2020 |

Untuk daftar dengan data demo sintetis, teks atribusinya berbeda. Teks tersebut menyatakan "Data demo sintetis yang dibuat oleh LUC Analytics. Tidak ada set data WRI yang dibaca untuk angka-angka ini."

Untuk membaca teks atribusi di aplikasi, tekan **Sumber data dan lisensi** di bagian bawah halaman. Teks lengkapnya ada di file `DATA-ATTRIBUTION.md` di repositori proyek.

**PERHATIAN:** Pertahankan baris-baris atribusi saat Anda menyalin data dari CSV ke file lain. Jika Anda menghapusnya, file baru tidak memberi tahu pembaca sumber dan lisensi data.

## Mengunduh konfigurasi peta

Konfigurasi peta menyimpan pengaturan peta Anda dalam sebuah file, sehingga Anda dapat menggunakannya lagi. Konfigurasi ini bukan ekspor hasil.

1. Di peta, tekan **Konfigurasi**.
2. Di **Konfigurasi tersimpan**, pilih konfigurasi.
3. Tekan **Unduh salinan**.

File ini adalah dokumen JSON dengan ekstensi `.mpky`. Untuk menambah file ke instalasi lain, tekan **Tambah dari komputer ini…** di peta instalasi itu. Untuk informasi lebih lanjut, lihat [04-maps.md](04-maps.md).

## Ekspor melalui baris perintah

Program juga memiliki perintah `luc-analytics export` untuk administrator. Perintah ini menulis CSV suatu daftar (`--analysis post2020` atau `--analysis alerts`) atau satu lokasi (`--analysis detail --location-id <id>`). Argumen `--start` dan `--end` mengatur tanggal peringatan. Argumen `--output` mengatur file. Tanpa `--output`, perintah menulis ke keluaran standar.

Perintah menggunakan pemeriksaan yang sama dengan aplikasi. Untuk seluruh daftar, daftar harus lengkap. Untuk satu lokasi, lokasi tersebut harus selesai. Jika pemeriksaan gagal, perintah tidak menulis file. Perintah menunjukkan pesan yang dimulai dengan `export_refused:` dan berhenti dengan kode keluar 1. Perintah tidak menulis file data yang digunakan.
