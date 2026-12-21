# Panduan pengguna LUC Analytics

> **Tidak didukung oleh WRI.** LUC Analytics adalah proyek independen. World Resources Institute (WRI) tidak mendukung, menyokong, atau memeliharanya. Kirim pertanyaan dan bug ke info@orchestratedcommons.org (perhatikan bahwa tidak ada komitmen dukungan).

> Panduan ini diterjemahkan oleh mesin dari bahasa Inggris dan mungkin mengandung kesalahan.

Panduan ini memberi tahu Anda cara memasang dan menggunakan LUC Analytics (LUCA).

Panduan ini adalah edisi Bahasa Indonesia dari panduan bahasa Inggris. Panduan bahasa Inggris ditulis dalam ASD-STE100 Simplified Technical English.

Edisi lain: [English](../README.md), [Español](../es/README.md), [Français](../fr/README.md), [Português](../pt/README.md).

## Halaman

| Halaman | Apa yang diberitahukan halaman |
|---|---|
| [1. Memasang dan memulai aplikasi](01-install-and-start.md) | Cara memasang, memulai, menghentikan, meningkatkan versi, dan menghapus aplikasi pada laptop Windows atau Mac dengan Docker Desktop. |
| [2. Daftar lokasi](02-lists.md) | Cara membuat, mengubah, dan menghapus daftar lokasi. |
| [3. Analisis dan hasil](03-analysis-and-results.md) | Cara menganalisis daftar dan cara membaca hasilnya. |
| [4. Peta](04-maps.md) | Cara menggunakan peta dan peta dasar. |
| [5. Ekspor](05-exports.md) | Cara mengeluarkan data dan laporan dari aplikasi, dan kapan setiap ekspor tidak tersedia. |
| [6. Pengaturan](06-settings.md) | Setiap bagian halaman **Pengaturan**, dan file konfigurasi. |
| [7. Masalah dan tindakan perbaikan](07-troubleshooting.md) | Penyebab masalah umum dan tindakan yang memperbaikinya. |

## Sebelum Anda mulai

Baca halaman 1 terlebih dahulu. Kemudian baca halaman 2 dan halaman 3 secara berurutan.

**PERINGATAN:** Baca teks biaya dan privasi di bawah **Sumber set data** di halaman 6 sebelum Anda menganalisis daftar. Analisis membaca data dari bucket dengan skema Peminta membayar (Requester Pays di AWS), dan AWS mengirim tagihan ke akun Anda.

## Sumber

Aplikasi ini menggunakan data dari World Resources Institute (WRI). Aplikasi ini juga menggunakan metode dari skrip sumber terbuka yang diterbitkan WRI: `post2020.py`, `ghg.py`, dan `hash_zarr.py` di [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring). WRI menerbitkan skrip ini di bawah Apache License 2.0. Aplikasi ini mengubah metode tersebut. WRI tidak menerbitkan, mensponsori, atau mendukung aplikasi ini.

Untuk kutipan data lengkap, lihat halaman atribusi data. Untuk kredit kode, lihat file NOTICE.
