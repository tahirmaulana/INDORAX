# Crypto Pay di SmartDooit

SmartDooit memiliki halaman Crypto Pay, kontrak adapter, API service, dan connector XoPay. Alur pembayaran browser melewati API SmartDooit sebelum mencapai XoPay.

## Struktur dan integrasi

- `src/pages/CryptoPaymentPage.tsx` menyediakan login XoPay, pemindai QR, alur QRIS dan CryptoPay Debit Card, konfirmasi pembayaran, pemrosesan, pemulihan status, dan struk.
- `src/pages/ConversionBuyForm.tsx` menampilkan quote beli USDC, total IDR termasuk estimasi pajak, dan memulihkan konversi pending dari API.
- `src/pages/ConversionSellForm.tsx` memuat quote dan saldo, meminta persetujuan transfer USDC melalui wallet Dynamic, lalu memantau settlement.
- `src/pages/PspDepositForm.tsx` mengirim deposit IDR dari akun XoPay ke saldo Indorax dan memulihkan status pending dari API.
- `src/pages/PspWithdrawalForm.tsx` mengirim withdrawal IDR dari saldo Indorax ke akun XoPay dengan email terverifikasi yang sama dan memulihkan status pending dari API.
- `src/api/client.ts` adalah client browser yang menggunakan kontrak API SmartDooit.
- `src/integration.tsx` mendefinisikan path `/crypto-pay`, label navigasi, dan ikon fitur.
- `api/src/app.ts` menyediakan route API SmartDooit.
- `api/src/session.ts` mengenkripsi token provider sebagai sesi adapter AES-256-GCM.
- `api/src/config.ts` memvalidasi konfigurasi proses API.
- `api/src/index.ts` menjalankan server API mandiri.
- `api/src/worker.ts` menyediakan entry point Cloudflare Workers.
- `api/wrangler.jsonc` mengatur nama Worker, runtime compatibility, dan variabel produksi.
- `api/src/providers/indorax.ts` meneruskan riwayat dan transaksi Crypto Pay ke API Indorax.
- `api/src/providers/xopay.ts` meneruskan operasi ke endpoint XoPay.

Aplikasi web mengimpor halaman dan metadata rute dari paket `@indoraxx/smartdooit`. `apps/web/src/App.tsx` memasang path dan navigasi ke shell Indorax. API service dapat dijalankan dan di-deploy secara mandiri dari `apps/smartdooit/api`.

## Tampilan beranda Crypto Pay

- Kartu utama menampilkan dua kolom: `QRIS` di kiri dan `CryptoPay Debit Card` di kanan. Tile `QRIS` menjalankan flow terpadu yang sebelumnya bernama `Pay with QRIS`; hanya label menu yang berubah.
- `CryptoPay Debit Card` hanya menampilkan detail Tap Card aktif yang terdaftar pada XoPay dengan service identifier `gpn-debit` dan terhubung ke akun Crypto Pay. Tile ini bukan aksi pembayaran langsung. Flow pembayaran dimulai saat kartu ditap pada proses load tagihan Tap Card di XoPay.
- Flow QRIS bertahap sebelumnya kini disisihkan dengan nama `XoPay QRIS`, dinonaktifkan, dan tidak ditampilkan dari beranda.
- Entry point `Scan & Bayar`, `Conversions Sell`, `PSP Withdrawal`, `Conversions Buy`, dan `PSP Deposit` disembunyikan dari beranda. Implementasi flow dan route terkait tetap dipertahankan; perubahan ini tidak menghapus atau mengubah endpoint.

## Rute browser dan SmartDooit API

| Metode | Path | Fungsi |
| --- | --- | --- |
| GET | `/crypto-pay` | Memuat halaman Crypto Pay. |
| GET | `/api/health` | Memeriksa kesiapan API SmartDooit. |
| POST | `/api/auth/login` | Menerima username dan password pembayar; menghasilkan sesi SmartDooit dan data wallet. |
| GET | `/api/me` | Mengambil wallet pembayar menggunakan sesi SmartDooit. |
| POST | `/api/qr/resolve` | Memvalidasi payload QR dan mengembalikan payment intent. |
| POST | `/api/payments` | Meneruskan permintaan pembayaran berupa QR, PIN, dan nominal opsional. |
| POST | `/api/dasp/cryptopay/qris/resolve` | Meresolve QRIS menggunakan sesi XoPay. |
| POST | `/api/dasp/cryptopay/qris/payments` | Membayar QRIS dengan payment reference idempoten. |
| GET | `/api/dasp/cryptopay/qris/payments/:paymentReference` | Memulihkan status pembayaran QRIS setelah respons terputus. |
| POST | `/api/protocol/cryptopay/qris/authorizations` | Memvalidasi sesi Dynamic dan XoPay serta konteks flow sebelum alur satu tombol dimulai. |
| GET | `/api/dasp/cryptopay/gpn-debit/card` | Mengambil kartu aktif `gpn-debit` yang terdaftar pada sesi XoPay. |
| POST | `/api/dasp/cryptopay/gpn-debit/resolve` | Memeriksa permintaan Tap Card `gpn-debit` yang dimuat melalui XoPay. |
| POST | `/api/dasp/cryptopay/gpn-debit/payments` | Membayar tagihan `gpn-debit` setelah sell dan withdrawal selesai. |
| GET | `/api/dasp/cryptopay/gpn-debit/payments/:paymentReference` | Memulihkan status pembayaran `gpn-debit` setelah respons terputus. |
| POST | `/api/protocol/cryptopay/gpn-debit/authorizations` | Memvalidasi sesi Dynamic dan XoPay sebelum sell dimulai. |
| GET | `/api/conversions/config` | Mengambil quote dan konfigurasi konversi dari API Indorax. |
| POST | `/api/account/synchronize` | Menyinkronkan wallet Dynamic dengan akun Indorax. |
| GET | `/api/wallet/onchain` | Membaca saldo on-chain wallet Dynamic. |
| GET | `/api/conversions` | Mengambil riwayat beli/jual USDC dari API Indorax. |
| GET | `/api/conversions/pending` | Memulihkan konversi Crypto Pay yang masih pending dari API Indorax. |
| GET | `/api/conversions/:conversionId` | Membaca dan merekonsiliasi status konversi. |
| POST | `/api/conversions/buy` | Membeli USDC melalui API Indorax. |
| POST | `/api/conversions/sell` | Menjual USDC melalui API Indorax. |
| POST | `/api/psp/deposit` | Membuat deposit IDR melalui API Indorax dan XoPay. |
| POST | `/api/psp/withdrawal` | Membuat withdrawal IDR melalui API Indorax dan XoPay. |
| GET | `/api/psp/deposits/pending` | Memulihkan deposit Crypto Pay yang masih pending dari API Indorax. |
| GET | `/api/psp/deposits/:depositId` | Membaca status deposit Crypto Pay dari API Indorax. |
| GET | `/api/psp/withdrawals/pending` | Memulihkan withdrawal Crypto Pay yang masih pending dari API Indorax. |
| GET | `/api/psp/withdrawals/:withdrawalId` | Membaca status withdrawal Crypto Pay dari API Indorax. |

Semua API route menggunakan base URL `VITE_SMARTDOOIT_API_URL`, yang menyertakan prefix `/api`, misalnya `http://localhost:3001/api`.

Semua route yang menggunakan API Indorax untuk konversi, termasuk konfigurasi, sinkronisasi akun, saldo, status, dan riwayat, memerlukan bearer token Dynamic serta header `X-SmartDooit-Session` yang berisi sesi adapter XoPay. API SmartDooit memvalidasi sesi XoPay di server; tanpa sesi aktif, request ditolak dengan HTTP 401 sebelum diteruskan ke Indorax. Riwayat konversi juga memerlukan login XoPay. Route transaksi menandai asal sebagai `CRYPTOPAY` menggunakan kunci internal antar-service; kunci tersebut tidak dikirim browser. API Indorax menyimpan asal pada transaksi, sehingga halaman riwayat menampilkan `CryptoPay: beli USDC`, `CryptoPay: jual USDC`, `CryptoPay: deposit`, atau `CryptoPay: withdrawal` hanya untuk transaksi dari SmartDooit.

Pada alur sell, halaman meminta konfigurasi quote, menyinkronkan wallet, dan membaca saldo melalui API SmartDooit. Wallet Dynamic meminta persetujuan untuk transfer USDC; setelah browser menerima transaction hash, SmartDooit mengirim hash tersebut ke API Indorax melalui `POST /api/conversions/sell`. Halaman memeriksa status melalui `GET /api/conversions/:conversionId`; transaksi dapat tercatat sebagai pending sebelum transfer diverifikasi dan IDR diselesaikan.

Pada alur buy, halaman menggunakan saldo IDR hasil sinkronisasi akun, menampilkan estimasi pajak dan USDC berdasarkan snapshot kurs, lalu mengirim nominal, snapshot, dan idempotency key ke API Indorax. Status pending dipulihkan melalui `/api/conversions/pending`; status konversi direkonsiliasi melalui `/api/conversions/:conversionId`. Proses payout buy memakai delegated signing treasury di API Indorax, yang saat ini mensyaratkan runtime Linux atau macOS.

Pada alur PSP deposit, halaman menyinkronkan wallet Dynamic, mengirim nominal dan idempotency key ke API Indorax, lalu mengambil status melalui endpoint pending dan status deposit setelah submit atau saat flow dibuka kembali. Tidak ada pending deposit yang disimpan di `localStorage`. API Indorax memilih route XoPay berdasarkan origin: native tetap memakai `/api/partner/deposits`, sedangkan Crypto Pay memakai `/api/dasp/deposit`.

Pada alur PSP withdrawal, halaman menyinkronkan wallet Dynamic, mengirim nominal dan idempotency key ke API Indorax, lalu mengambil status pending dari backend setelah submit atau saat halaman dibuka kembali. Tidak ada pending withdrawal yang disimpan di `localStorage`. API Indorax memproses ledger withdrawal dan memilih route XoPay berdasarkan origin: native tetap memakai `/api/partner/withdrawals`, sedangkan Crypto Pay memakai `/api/dasp/withdrawal`.

| Route SmartDooit | Route API Indorax | Endpoint XoPay |
| --- | --- | --- |
| `GET /api/conversions/config` | `GET /api/config` | — |
| `POST /api/account/synchronize` | `POST /api/auth/synchronize` | — |
| `GET /api/wallet/onchain` | `GET /api/wallet/onchain` | — |
| `GET /api/conversions` | `GET /api/conversions` | — |
| `GET /api/conversions/pending` | `GET /api/conversions/pending` | — |
| `GET /api/conversions/:conversionId` | `GET /api/conversions/:conversionId` | — |
| `POST /api/conversions/buy` | `POST /api/conversions/buy` | — |
| `POST /api/conversions/sell` | `POST /api/conversions/sell` | — |
| `POST /api/psp/deposit` | `POST /api/deposits` | `POST /api/dasp/deposit` |
| `POST /api/psp/withdrawal` | `POST /api/withdrawals` | `POST /api/dasp/withdrawal` |
| `GET /api/psp/deposits/pending` | `GET /api/deposits/pending` | — |
| `GET /api/psp/deposits/:depositId` | `GET /api/deposits/:depositId` | — |
| `GET /api/psp/withdrawals/pending` | `GET /api/withdrawals/pending` | — |
| `GET /api/psp/withdrawals/:withdrawalId` | `GET /api/withdrawals/:withdrawalId` | — |
| `POST /api/dasp/cryptopay/qris/resolve` | — | `POST /api/psp/cryptopay/qris/resolve` |
| `POST /api/dasp/cryptopay/qris/payments` | — | `POST /api/psp/cryptopay/qris/payments` |
| `GET /api/dasp/cryptopay/qris/payments/:paymentReference` | — | `GET /api/psp/cryptopay/qris/payments/:paymentReference` |
| `GET /api/dasp/cryptopay/gpn-debit/card` | — | `GET /api/me/tap-card/gpn-debit` |
| `POST /api/dasp/cryptopay/gpn-debit/resolve` | — | `POST /api/psp/cryptopay/gpn-debit/resolve` |
| `POST /api/dasp/cryptopay/gpn-debit/payments` | — | `POST /api/psp/cryptopay/gpn-debit/payments` |
| `GET /api/dasp/cryptopay/gpn-debit/payments/:paymentReference` | — | `GET /api/psp/cryptopay/gpn-debit/payments/:paymentReference` |
| `POST /api/protocol/cryptopay/gpn-debit/authorizations` | — | `POST /api/protocol/cryptopay/gpn-debit/authorizations` |

## CryptoPay Debit Card (`gpn-debit`)

The Tap Card service identifier is exactly `gpn-debit` (lowercase with a
hyphen). XoPay determines the card service when NFC is tapped. Native cards
continue through native Tap Card routes; a `gpn-debit` tap creates a pending
request through XoPay's isolated `/api/psp/cryptopay/gpn-debit/resolve` route.
The SmartDooit browser polls `/api/dasp/cryptopay/gpn-debit/resolve` with an
empty JSON object using the payer's XoPay session and receives only that
authenticated payer's pending request.

The CryptoPay Debit Card tile is informational: it displays the active
`gpn-debit` card details returned by `/api/dasp/cryptopay/gpn-debit/card` and
does not initiate payment. When a pending request arrives, the Indorax
CryptoPay page shows bill confirmation, then the processing state while sell
and withdrawal run. It authorizes the flow through the paired protocol routes,
then submits the PIN and payment reference to the isolated GPN payment route.
After confirmation, the page displays the transaction receipt in a success
modal and automatically returns to the Crypto Pay menu, matching QRIS behavior.
The same reference is used for retries and status recovery.

XoPay's merchant Tap Card screen remains open to show the loaded bill and wait
for the payer's completed result. The GPN payment path shares XoPay's native
Tap Card ledger-settlement helper but records its own transaction type; it
does not replace or redirect native routes.

## Connector XoPay

API SmartDooit menerjemahkan route adapter ke endpoint provider berikut:

| Route SmartDooit | Endpoint XoPay | Data utama |
| --- | --- | --- |
| `POST /api/auth/login` | `POST /api/auth/login` | Username dan password; respons wallet dan token provider. |
| `GET /api/me` | `GET /api/me` | Token provider; respons wallet dan saldo IDR. |
| `POST /api/qr/resolve` | `POST /api/qr/resolve` | Payload QR; respons ID payment intent, penerima, nominal, dan waktu kedaluwarsa. |
| `POST /api/payments` | `POST /api/payments` | Payload QR, PIN, dan nominal opsional; respons transaksi, payer, dan payee. |
| `POST /api/dasp/cryptopay/qris/resolve` | `POST /api/psp/cryptopay/qris/resolve` | Payload QRIS; respons payment intent QRIS. |
| `POST /api/dasp/cryptopay/qris/payments` | `POST /api/psp/cryptopay/qris/payments` | QR, PIN, nominal opsional, dan payment reference UUID. |
| `GET /api/dasp/cryptopay/qris/payments/:paymentReference` | `GET /api/psp/cryptopay/qris/payments/:paymentReference` | Status dan hasil pembayaran QRIS untuk reference tersebut. |
| `POST /api/protocol/cryptopay/qris/authorizations` | `POST /api/protocol/cryptopay/qris/authorizations` | Validasi berurutan pada Indorax dan XoPay tanpa mengirim PIN. |
| `GET /api/dasp/cryptopay/gpn-debit/card` | `GET /api/me/tap-card/gpn-debit` | Detail kartu `gpn-debit` aktif milik sesi XoPay. |
| `POST /api/dasp/cryptopay/gpn-debit/resolve` | `POST /api/psp/cryptopay/gpn-debit/resolve` | Poll permintaan Tap Card yang dibuat oleh XoPay. |
| `POST /api/dasp/cryptopay/gpn-debit/payments` | `POST /api/psp/cryptopay/gpn-debit/payments` | Payment reference dan PIN pembayar setelah withdrawal selesai. |
| `GET /api/dasp/cryptopay/gpn-debit/payments/:paymentReference` | `GET /api/psp/cryptopay/gpn-debit/payments/:paymentReference` | Status dan hasil GPN Debit untuk pemulihan respons. |
| `POST /api/protocol/cryptopay/gpn-debit/authorizations` | `POST /api/protocol/cryptopay/gpn-debit/authorizations` | Validasi berurutan pada Indorax dan XoPay sebelum sell. |

API service membaca `XOPAY_API_BASE_URL`, lalu menambahkan path endpoint provider. Contoh base URL: `https://<host-xopay>/api`.

Untuk permintaan transfer dari backend Indorax ke XoPay, gunakan konfigurasi
`XOPAY_PUBLIC_DASP_WITHDRAWAL_URL` dan `XOPAY_PUBLIC_DASP_DEPOSIT_URL` untuk
route Crypto Pay. Kedua endpoint memakai `INDORAX_WITHDRAWAL_API_KEY` yang sama
dengan konfigurasi route partner; nilainya hanya berada di backend.

## Sesi dan alur data

1. Browser mengirim login ke `POST /api/auth/login`.
2. API SmartDooit meneruskan kredensial ke XoPay. Token XoPay dienkripsi menjadi token sesi adapter; browser menerima token adapter dan menyimpannya di `sessionStorage` sebagai `smartdooit_session`.
3. Browser menyertakan token adapter dengan header `Authorization: Bearer <token>` pada route XoPay. Untuk route Indorax, browser mengirim token Dynamic di `Authorization` dan token adapter di `X-SmartDooit-Session`; API memvalidasi keduanya sebelum meneruskan request.
4. SmartDooit mendekripsi token adapter di server dan meneruskan token XoPay ke endpoint provider. Masa berlaku sesi mengikuti expiry JWT XoPay.
5. Setelah QR dibaca, browser meminta resolusi tagihan. Halaman menampilkan penerima dan nominal sebelum pembayar mengonfirmasi.
6. Browser mengirim QR, PIN, dan nominal opsional ke route pembayaran. API SmartDooit meneruskannya ke XoPay, lalu halaman menampilkan respons sebagai struk.
7. Logout menghapus token sesi adapter dari `sessionStorage`.
8. Untuk sell, pengguna harus login XoPay terlebih dahulu. Setelah quote dan saldo dimuat, wallet Dynamic meminta persetujuan transfer USDC; SmartDooit kemudian meneruskan hash transaksi ke API Indorax dan memantau status settlement.
9. Flow `Pay with QRIS` meresolve QR dengan route terisolasi, lalu menampilkan satu form berisi detail pembayaran, estimasi sell, dan PIN. Setelah konfirmasi, UI hanya menampilkan status pemrosesan sementara sell, withdrawal net hasil sell ke XoPay, dan pembayaran QR berjalan berurutan di belakang layar. Konfirmasi transaksi wallet Dynamic untuk transfer USDC tetap muncul sebagai otorisasi wallet; PIN hanya dikirim ke XoPay pada pembayaran terakhir. Setelah sukses, modal menampilkan ID pembayaran dan hash transaksi USDC lalu kembali ke menu Crypto Pay setelah 5 detik. Payment reference UUID yang sama digunakan untuk memulihkan percobaan pembayaran yang responsnya terputus. Flow QRIS lama tetap menggunakan tahapan konfirmasi yang sudah ada. Sisa saldo tetap di balance biasa XoPay; flow ini tidak membuat transaksi refund atau saldo penampung QRIS.
10. Flow CryptoPay Debit Card menerima permintaan melalui polling route terisolasi setelah Tap Card `gpn-debit` dimuat di XoPay. Halaman menampilkan detail tagihan dan kartu, meminta konfirmasi serta PIN, mengotorisasi konteks Dynamic/XoPay sebelum sell, lalu menjalankan sell, withdrawal, dan payment berurutan. PIN hanya dikirim ke route payment XoPay, dengan payment reference yang sama untuk retry dan recovery. Success modal menampilkan hasil transaksi dan kembali otomatis ke menu setelah 5 detik.

Kredensial login dan PIN diproses dalam memori lalu diteruskan ke XoPay; PIN tidak disimpan bersama flow QRIS. Status flow QRIS disimpan lokal per wallet agar tahap sell, withdrawal, atau pembayaran dapat dipulihkan setelah refresh. Token provider disimpan sebagai sesi terenkripsi dan didekripsi sementara di memori API saat request terautentikasi diteruskan.

## Konfigurasi dan proses

### API SmartDooit

Variabel proses API didefinisikan di `api/.env.example`:

- `XOPAY_API_BASE_URL`: base URL provider yang berakhiran `/api`.
- `INDORAX_API_BASE_URL`: origin API Indorax tanpa path, misalnya `http://localhost:4000`.
- `SMARTDOOIT_INTERNAL_API_KEY`: kunci 64 karakter hexadecimal yang harus sama dengan nilai di `.env` root untuk API Indorax.
- `SMARTDOOIT_SESSION_ENCRYPTION_KEY`: kunci AES-256 berbentuk 64 karakter hexadecimal.
- `SMARTDOOIT_CORS_ORIGINS`: daftar origin web Indorax yang dipisahkan koma.
- `HOST` dan `PORT`: alamat bind server; default lokal `0.0.0.0:3001`.

Buat kunci sesi dengan:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Jalankan service dari root repository:

```powershell
npm run dev:smartdooit-api
```

Untuk menguji Crypto Pay di dalam shell Indorax, jalankan service berikut secara bersamaan di terminal terpisah dari root repository:

```powershell
npm run dev:api
npm run dev:smartdooit-api
npm run dev:web
```

`dev:api` menyediakan data untuk shell Indorax, seperti sinkronisasi akun, kurs, dan saldo. Request login XoPay, resolusi QR, serta pembayaran dari Crypto Pay melewati `dev:smartdooit-api`.

Sebelum menjalankan versi API yang menyimpan asal transaksi, terapkan migration `apps/api/src/database/migrations/011_transaction_origin.sql` ke database target. Untuk database lokal, jalankan `npm run db:migrate` setelah `DATABASE_URL` di `.env` menunjuk ke database lokal yang benar. Migration tidak dijalankan otomatis oleh proses API; terapkan pada database sebelum deploy API Indorax dan SmartDooit yang menggunakan route baru.

### Frontend dan deployment

- API produksi berjalan di Cloudflare Worker `smartdooit`: `https://smartdooit.maulanataheer.workers.dev`.
- URL API frontend adalah `https://smartdooit.maulanataheer.workers.dev/api`.
- `api/wrangler.jsonc` menetapkan upstream XoPay/Indorax dan origin frontend produksi.
- `SMARTDOOIT_INTERNAL_API_KEY` serta `SMARTDOOIT_SESSION_ENCRYPTION_KEY` disimpan sebagai Cloudflare secret bindings; jangan masukkan nilainya ke file yang di-commit.
- Frontend menggunakan `VITE_SMARTDOOIT_API_URL`; Dockerfile memberikan default ke URL Worker produksi tersebut, dan build arg dapat menggantinya untuk environment lain.
- Dockerfile API: `apps/smartdooit/api/Dockerfile`, dengan build context root repository.
- Dockerfile frontend meneruskan `VITE_SMARTDOOIT_API_URL` ke Vite build.
- Atur `SMARTDOOIT_CORS_ORIGINS` ke origin frontend yang digunakan, termasuk `http://localhost:5173` untuk pengembangan lokal.

#### Deploy Worker secara manual

Deployment Worker dilakukan manual dari root repository, bukan otomatis saat push. File `apps/smartdooit/api/.env` harus berisi `Cloudflare_Account_ID`, `Cloudflare_Account_API_Token`, `SMARTDOOIT_INTERNAL_API_KEY`, dan `SMARTDOOIT_SESSION_ENCRYPTION_KEY`. File tersebut diabaikan Git; jangan commit atau membagikan nilainya.

Jalankan dari Git Bash di root repository. Script ini memuat kredensial lokal tanpa mencetak nilainya, memperbarui secret Worker, lalu deploy source:

```bash
set -euo pipefail
cd /d/project-vscode/TEST-ONLY/INDORAX

source <(sed 's/\r$//' apps/smartdooit/api/.env)
: "${Cloudflare_Account_ID:?Missing Cloudflare_Account_ID in apps/smartdooit/api/.env}"
: "${Cloudflare_Account_API_Token:?Missing Cloudflare_Account_API_Token in apps/smartdooit/api/.env}"
: "${SMARTDOOIT_INTERNAL_API_KEY:?Missing SMARTDOOIT_INTERNAL_API_KEY in apps/smartdooit/api/.env}"
: "${SMARTDOOIT_SESSION_ENCRYPTION_KEY:?Missing SMARTDOOIT_SESSION_ENCRYPTION_KEY in apps/smartdooit/api/.env}"

export CLOUDFLARE_ACCOUNT_ID="$Cloudflare_Account_ID"
export CLOUDFLARE_API_TOKEN="$Cloudflare_Account_API_Token"

printf '%s' "$SMARTDOOIT_INTERNAL_API_KEY" |
  npm exec --yes --package=wrangler@4 -- wrangler secret put SMARTDOOIT_INTERNAL_API_KEY \
    --config apps/smartdooit/api/wrangler.jsonc
printf '%s' "$SMARTDOOIT_SESSION_ENCRYPTION_KEY" |
  npm exec --yes --package=wrangler@4 -- wrangler secret put SMARTDOOIT_SESSION_ENCRYPTION_KEY \
    --config apps/smartdooit/api/wrangler.jsonc

npm exec --yes --package=wrangler@4 -- wrangler deploy \
  --config apps/smartdooit/api/wrangler.jsonc

curl -fsS https://smartdooit.maulanataheer.workers.dev/api/health
```

Setelah deploy, periksa `https://smartdooit.maulanataheer.workers.dev/api/health`; respons yang diharapkan adalah HTTP 200 dengan status `ok`.

XoPay tetap mengelola akun, saldo, QR, dan transaksi. Rute `/api/deposits` serta `/api/withdrawals` pada `apps/api` tetap melayani alur deposit dan withdrawal Indorax.

## Pengujian

```powershell
npm test --workspace @indoraxx/smartdooit-api
npm run typecheck --workspace @indoraxx/smartdooit-api
npm run build --workspace @indoraxx/smartdooit-api
```
