# INDORAX

INDORAX adalah dummy bursa testnet untuk mock-ledger IDR dan USDC di jaringan Optimism Sepolia. Proyek ini menggunakan Dynamic untuk autentikasi embedded-wallet dengan Google OAuth.

## Status

- Saldo IDR adalah saldo mock database yang disimpan di PostgreSQL.
- USDC dan ETH wallet merupakan testnet di jaringan Optimism Sepolia.

## Struktur Proyek

- `apps/web` - React dan Vite frontend.
- `apps/smartdooit` - implementasi Crypto Pay dan scanner QR XoPay.
- `apps/api` - API Hono untuk autentikasi, sinkronisasi akun, saldo dompet,
dan webhook Dynamic.
- `apps/worker` - workspace worker konversi.
- `packages/shared` - tipe dan konfigurasi bersama.

## Infrastruktur

- Node.js
- pnpm
- Dynamic
- PostgreSQL database
- Optimism Sepolia RPC endpoint

## CI dan deployment Railway

GitHub Actions menjalankan tes, typecheck, dan build pada setiap pull request
serta push ke `main`. Untuk deployment otomatis dari GitHub, hubungkan service
`indorax-api` di Railway ke repository `tahirmaulana/INDORAX`, pilih branch
`main`, dan biarkan root directory di root repository. [`railway.json`](./railway.json)
mengarahkan build ke Dockerfile API. Aktifkan **Wait for CI** di pengaturan
service Railway agar deployment menunggu workflow CI berhasil.

## Deployment web ke Railway

Webapp dibangun dari root repository menggunakan
[`apps/web/Dockerfile`](apps/web/Dockerfile). Service Railway `indorax-tahir`
menggunakan domain `https://indorax-tahir.up.railway.app`; URL API dan Dynamic
environment ID diberikan melalui variabel build `VITE_API_URL` dan
`VITE_DYNAMIC_ENVIRONMENT_ID`.

GitHub Actions workflow
[`railway-web-deploy.yml`](.github/workflows/railway-web-deploy.yml) deploy
setelah CI berhasil untuk push ke `main`, dan dapat dijalankan manual dari tab
**Actions**. Workflow memerlukan repository secret `RAILWAY_TOKEN` yang berisi
project token dari Railway. API berjalan di
`https://indorax-api.up.railway.app`; pastikan origin web Railway tercantum di
`CORS_ORIGINS` pada service API.

## Crypto Pay

Implementasi Crypto Pay berada di workspace `apps/smartdooit`. Workspace ini
memuat halaman, route metadata, client adapter browser, API service mandiri,
connector XoPay, konfigurasi, dan pengujian. Aplikasi web Indorax memasang
metadata route `/crypto-pay`; browser mengirim request ke API SmartDooit, yang
meneruskannya ke XoPay. Origin web harus diizinkan oleh
`SMARTDOOIT_CORS_ORIGINS` pada service API SmartDooit.

Jalankan API SmartDooit secara lokal dengan `npm run dev:smartdooit-api`.
Salin `apps/smartdooit/api/.env.example` ke `apps/smartdooit/api/.env`, buat
`SMARTDOOIT_SESSION_ENCRYPTION_KEY` dengan perintah yang tercantum di
[`apps/smartdooit/smartdooit.md`](apps/smartdooit/smartdooit.md), lalu atur
`VITE_SMARTDOOIT_API_URL=http://localhost:3001/api` untuk web.

## Persiapan lokal

Dari root repositori:

```powershell
Copy-Item .env.example .env
pnpm install --frozen-lockfile
```

Atur nilai environment di `.env` sebelum memulai layanan:

| Variabel | Tujuan |
| --- | --- |
| `DATABASE_URL` | String koneksi PostgreSQL yang digunakan oleh API dan worker. |
| `DYNAMIC_ENVIRONMENT_ID` | ID lingkungan Dynamic yang digunakan oleh API dan handler webhook. |
| `VITE_DYNAMIC_ENVIRONMENT_ID` | ID lingkungan Dynamic yang digunakan oleh aplikasi web. |
| `DYNAMIC_JWKS_URL` | URL JSON Web Key Set Dynamic yang digunakan untuk memverifikasi access token. |
| `DYNAMIC_WEBHOOK_SECRET` | Secret yang digunakan untuk memverifikasi webhook Dynamic yang ditandatangani. |
| `DYNAMIC_DELEGATION_STORAGE_KEY_BASE64` | Key 32 byte berenkode Base64 untuk mengenkripsi materi delegation yang disimpan. |
| `DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PATH` | Path ke private key RSA yang digunakan untuk mendekripsi payload webhook delegation. API juga mendukung `DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PEM`. |
| `OWNER_DYNAMIC_USER_ID` | ID pengguna Dynamic yang mengidentifikasi pemilik treasury. |
| `TREASURY_WALLET_ADDRESS` | Alamat dompet treasury kanonis yang diperiksa oleh handler webhook. |
| `OP_SEPOLIA_RPC_URL` | Endpoint RPC Optimism Sepolia yang digunakan untuk pembacaan on-chain. |
| `CORS_ORIGINS` | Origin web yang dipisahkan koma dan diizinkan memanggil API, seperti `http://localhost:5173`. |
| `VITE_API_URL` | URL dasar API untuk aplikasi web. Biarkan kosong saat API disajikan dari origin yang sama. |
| `VITE_SMARTDOOIT_API_URL` | URL dasar API SmartDooit, termasuk `/api`; frontend membacanya saat build. |
| `XOPAY_PUBLIC_WITHDRAWAL_URL` | URL publik HTTPS XoPay `POST /api/partner/withdrawals`; tidak boleh memakai localhost atau private hostname. |
| `XOPAY_PUBLIC_DEPOSIT_URL` | URL publik HTTPS XoPay `POST /api/partner/deposits`; tidak boleh memakai localhost atau private hostname. |
| `XOPAY_PUBLIC_DASP_WITHDRAWAL_URL` | URL publik HTTPS XoPay `POST /api/dasp/withdrawal` untuk origin CryptoPay; tidak boleh memakai localhost atau private hostname. |
| `XOPAY_PUBLIC_DASP_DEPOSIT_URL` | URL publik HTTPS XoPay `POST /api/dasp/deposit` untuk origin CryptoPay; tidak boleh memakai localhost atau private hostname. |
| `INDORAX_WITHDRAWAL_API_KEY` | Bearer key acak minimal 32 karakter; nilainya harus sama dengan konfigurasi XoPay dan hanya disimpan di backend. |

API SmartDooit memiliki environment service tersendiri. Atur `XOPAY_API_BASE_URL`,
`SMARTDOOIT_SESSION_ENCRYPTION_KEY`, `SMARTDOOIT_CORS_ORIGINS`, `HOST`, dan
`PORT` pada `apps/smartdooit/api/.env` lokal atau service Railway SmartDooit API.

Skema database ada di
[`apps/api/src/database/schema.sql`](apps/api/src/database/schema.sql). Terapkan
skema tersebut hanya ke database baru yang kosong, misalnya melalui Neon SQL Editor.
Untuk database yang sudah berisi data, jalankan `pnpm run db:migrate` sebelum
men-deploy versi API ini.
Migrasi 010 menghapus tabel pembayaran Crypto Pay dan webhook DOOIT lama beserta
datanya.

Mulai API dan aplikasi web di terminal terpisah:

```powershell
pnpm run dev:api
pnpm run dev:web
```

Worker dapat dimulai secara terpisah dengan `pnpm run dev:worker`; saat ini worker
hanya memeriksa konfigurasi dan mengirim heartbeat. Outbox withdrawal IDR ke
XoPay diproses oleh background processor di proses API.

## Skrip yang tersedia

| Perintah | Deskripsi |
| --- | --- |
| `pnpm run dev:web` | Mulai frontend Vite. |
| `pnpm run dev:api` | Mulai API dalam mode watch. |
| `pnpm run dev:worker` | Mulai worker dalam mode watch. |
| `pnpm run build` | Build semua workspace. |
| `pnpm run typecheck` | Type-check semua workspace. |
| `pnpm test` | Jalankan tes workspace yang mendefinisikan skrip tes. |

## Endpoint API

- `GET /api/health` - Konektivitas API, database, dan Optimism Sepolia.
- `GET /api/config` - Konfigurasi jaringan publik dan kutipan konversi.
- `POST /api/webhooks/dynamic` - Penerima webhook Dynamic.
- `GET /api/auth/me` dan `POST /api/auth/synchronize` - Operasi akun
  terautentikasi.
- `POST /api/withdrawals` - Customer memindahkan saldo IDR ke XoPay dengan
  header `Idempotency-Key` dan body `{ "amount": 50000 }`.
- `GET /api/withdrawals` dan `GET /api/withdrawals/:withdrawalId` - Riwayat dan
  status withdrawal milik customer yang sedang login.
- `GET /api/wallet/onchain` - Saldo Optimism Sepolia terautentikasi.
- `GET /api/owner/treasury-automation` - Status delegation khusus owner.

### Withdrawal IDR ke XoPay

Email dari Dynamic access token dipakai untuk mencari tepat satu akun XoPay
aktif yang mempunyai Google identity dengan `email_verified = TRUE` dan alamat
email yang sama, tanpa membedakan kapitalisasi. Request mengurangi saldo
tersedia customer dan mengkredit saldo reserved owner Indorax. Sebelum request
dikirim ke XoPay, Indorax mendebit kembali saldo reserved owner dan mencatat
tahap tersebut secara idempotent. XoPay lalu mengkredit treasury `indorax`,
mendebit treasury untuk transfer, kemudian mengkredit customer dalam satu
transaksi database yang idempotent berdasarkan withdrawal ID. Jika XoPay
menolak secara definitif, Indorax mengembalikan saldo customer; kegagalan
jaringan dijadwalkan untuk dicoba ulang.