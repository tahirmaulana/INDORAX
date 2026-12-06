# INDORAX

INDORAX adalah dummy bursa testnet untuk mock-ledger IDR dan USDC di jaringan Optimism Sepolia. Proyek ini menggunakan Dynamic untuk autentikasi embedded-wallet dengan Google OAuth.

## Preview

https://indorax-tahir.fly.dev/funds

## Status

- Saldo IDR adalah saldo mock database yang disimpan di PostgreSQL.
- USDC dan ETH wallet merupakan testnet di jaringan Optimism Sepolia.

## Struktur Proyek

- `apps/web` - React dan Vite frontend.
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

## Deployment web ke Fly.io

Webapp dibangun dari root repository menggunakan
[`apps/web/Dockerfile`](apps/web/Dockerfile) dan konfigurasi
[`fly.toml`](./fly.toml). App Fly.io menggunakan nama `indorax-tahir`; API tetap
berjalan di Railway. GitHub Actions workflow
[`fly-deploy.yml`](.github/workflows/fly-deploy.yml) deploy setelah CI berhasil
untuk push ke `main`, dan juga dapat dijalankan manual dari tab **Actions**.
Workflow memerlukan repository secret `FLY_API_TOKEN`; buat token khusus app
dengan `flyctl tokens create deploy --app indorax-tahir` lalu simpan sebagai
secret tersebut. Build arguments `VITE_*` di `fly.toml` adalah konfigurasi
publik frontend, bukan tempat untuk menyimpan secret.

Origin `https://indorax-tahir.fly.dev` harus tercantum di `CORS_ORIGINS` pada
service API Railway agar browser dapat mengakses API.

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

Skema database ada di
[`apps/api/src/database/schema.sql`](apps/api/src/database/schema.sql). Terapkan
skema tersebut hanya ke database baru yang kosong, misalnya melalui Neon SQL Editor.

Mulai API dan aplikasi web di terminal terpisah:

```powershell
pnpm run dev:api
pnpm run dev:web
```

Worker dapat dimulai secara terpisah dengan `pnpm run dev:worker`; saat ini worker
hanya memeriksa konfigurasi dan mengirim heartbeat.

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
- `GET /api/wallet/onchain` - Saldo Optimism Sepolia terautentikasi.
- `GET /api/owner/treasury-automation` - Status delegation khusus owner.