# Crypto Pay: rute yang digunakan

Dokumen ini mencatat rute frontend dan endpoint XoPay yang dipanggil oleh implementasi Crypto Pay saat ini.

## Rute frontend

| Metode | Path | Keterangan |
| --- | --- | --- |
| GET (navigasi browser) | `/crypto-pay` | Halaman Crypto Pay di aplikasi web Indorax. Rute ini memuat `CryptoPaymentPage`; tautannya tersedia di navigasi sidebar dan menu header. |

Pendaftaran rute dan tautan navigasi saat ini berada di `apps/web/src/App.tsx`. Implementasi halaman berada di `apps/smartdooit/src/pages/CryptoPaymentPage.tsx`.

### Penjelasan rute frontend

`/crypto-pay` adalah alamat browser untuk halaman Crypto Pay. Aplikasi web Indorax menangani path ini dan menampilkan halaman dari paket SmartDooit. Sidebar dan menu header mengarahkan pengguna ke alamat yang sama.

## Endpoint API XoPay

Semua endpoint di bawah relatif terhadap `VITE_XOPAY_API_URL`. Isi variabel dengan base URL API, misalnya `https://<host-xopay>/api`; client menambahkan path endpoint ke URL tersebut.

| Metode | Path | Kegunaan |
| --- | --- | --- |
| POST | `/auth/login` | Login dengan `{ "username": "...", "password": "..." }`. Respons token disimpan di `sessionStorage` sebagai `xopay_token`. |
| GET | `/me` | Memuat wallet akun yang sedang login saat sesi dipulihkan. Mengirim `Authorization: Bearer <token>`. |
| POST | `/qr/resolve` | Memeriksa payload QR dengan `{ "qr": "..." }` dan memperoleh detail payment intent. Mengirim token bila tersedia. |
| POST | `/payments` | Membayar dengan `{ "qr": "...", "pin": "..." }`, atau `{ "qr": "...", "amount": 123, "pin": "..." }` untuk tagihan yang mengizinkan nominal input. Mengirim token bila tersedia. |

### Penjelasan endpoint API

- **`POST /auth/login`** mengirim username dan password ke XoPay. Jika berhasil, token sesi disimpan di `sessionStorage`, sedangkan data wallet digunakan untuk menampilkan akun dan saldo.
- **`GET /me`** mengambil ulang wallet berdasarkan token yang tersimpan ketika halaman dibuka kembali. Token valid memulihkan tampilan akun.
- **`POST /qr/resolve`** mengirim teks hasil pemindaian QR agar XoPay memvalidasi dan mengembalikan detail tagihan, seperti penerima dan nominal. Halaman menampilkan rincian sebelum pembayar mengonfirmasi lewat `/payments`.
- **`POST /payments`** mengirim QR, PIN, dan nominal bila diperlukan untuk meminta XoPay memproses pembayaran. Endpoint ini dipanggil setelah pengguna meninjau dan mengonfirmasi tagihan. Hasilnya digunakan untuk menampilkan struk transaksi.
- Header `Authorization: Bearer <token>` menyertai permintaan `/me`, `/qr/resolve`, dan `/payments`. `/auth/login` menerima kredensial dan menghasilkan token sesi.

Logout menghapus `xopay_token` dari `sessionStorage` pada browser.

## Paket data, tujuan, dan pengguna

### Paket frontend

Aplikasi web mengimpor halaman dari paket `@indoraxx/smartdooit`. Paket ini menyediakan halaman Crypto Pay dan client XoPay. Saat pengguna membuka `/crypto-pay`, aplikasi web memuat halaman tersebut dan client SmartDooit mengelola request ke XoPay.

### Data yang dikirim ke XoPay

| Rute | Data keluar dari browser | Tujuan dan pemakai |
| --- | --- | --- |
| `POST /auth/login` | Username dan password | Dikirim dari halaman login Crypto Pay langsung ke XoPay untuk autentikasi pengguna/pembayar. Respons berisi token dan wallet. |
| `GET /me` | Token pada header `Authorization` | Dikirim ke XoPay untuk memulihkan wallet milik pembayar. Respons berisi data wallet, termasuk saldo IDR. |
| `POST /qr/resolve` | Teks QR pada `{ "qr": "..." }`, serta token sesi saat tersedia | Dikirim ke XoPay agar payload tagihan diperiksa. Respons berisi payment intent: ID, penerima, nominal (bisa kosong untuk QR nominal-variabel), dan waktu kedaluwarsa. Halaman menampilkan rincian ini kepada pembayar sebelum konfirmasi. |
| `POST /payments` | Teks QR dan PIN; nominal juga dikirim jika dipilih/diperlukan | Dikirim ke XoPay untuk memproses pembayaran dari wallet pembayar ke penerima yang ditentukan QR. Respons berisi transaksi serta data payer dan payee; halaman menampilkan hasilnya sebagai struk. |

Data wallet yang digunakan UI mencakup ID, username, nama tampilan, saldo, dan mata uang. Hasil transaksi memuat ID transaksi, nominal, status, dan waktu transaksi.

### Pihak yang terlibat

- **Pembayar** memakai halaman Crypto Pay untuk login, memindai QR, meninjau tagihan, memasukkan PIN, dan melihat struk.
- **Penerima/payee** ditentukan oleh payment intent dari QR. UI menampilkan identitas penerima sebelum pembayaran; kredensial login yang digunakan adalah milik pembayar.
- **XoPay** menerima request API, memvalidasi sesi dan QR, lalu menangani pemrosesan pembayaran.
- **Indorax web** memuat UI SmartDooit. Browser mengirim request API Crypto Pay langsung ke URL XoPay yang dikonfigurasi.

## Konfigurasi

- Variabel frontend: `VITE_XOPAY_API_URL`.
- Client yang membentuk request: `apps/smartdooit/src/auth/xopay.ts`.
- Nilai `VITE_*` harus tersedia saat frontend dibuild. Untuk deployment Railway, atur variabel pada service frontend; Docker build meneruskannya ke build Vite.
- Browser mengakses API XoPay secara langsung. Karena itu, origin frontend Indorax juga harus diizinkan oleh konfigurasi CORS pada server XoPay.

## Alur ringkas

1. Pengguna membuka `/crypto-pay`.
2. Halaman memulihkan sesi lewat `GET /me` saat token tersimpan. Pengguna membuat sesi lewat `POST /auth/login`.
3. Setelah QR dibaca, halaman memanggil `POST /qr/resolve`.
4. Setelah pengguna mengonfirmasi pembayaran, halaman memanggil `POST /payments`.