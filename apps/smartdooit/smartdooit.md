# Crypto Pay di SmartDooit

SmartDooit memiliki halaman Crypto Pay, kontrak adapter, API service, dan connector XoPay. Alur pembayaran browser melewati API SmartDooit sebelum mencapai XoPay.

## Struktur dan integrasi

- `src/pages/CryptoPaymentPage.tsx` menyediakan login, pemindai QR, konfirmasi pembayaran, dan struk.
- `src/api/client.ts` adalah client browser yang menggunakan kontrak API SmartDooit.
- `src/integration.tsx` mendefinisikan path `/crypto-pay`, label navigasi, dan ikon fitur.
- `api/src/app.ts` menyediakan route API SmartDooit.
- `api/src/session.ts` mengenkripsi token provider sebagai sesi adapter AES-256-GCM.
- `api/src/config.ts` memvalidasi konfigurasi proses API.
- `api/src/index.ts` menjalankan server API mandiri.
- `api/src/providers/xopay.ts` meneruskan operasi ke endpoint XoPay.

Aplikasi web mengimpor halaman dan metadata rute dari paket `@indoraxx/smartdooit`. `apps/web/src/App.tsx` memasang path dan navigasi ke shell Indorax. API service dapat dijalankan dan di-deploy secara mandiri dari `apps/smartdooit/api`.

## Rute browser dan SmartDooit API

| Metode | Path | Fungsi |
| --- | --- | --- |
| GET | `/crypto-pay` | Memuat halaman Crypto Pay. |
| GET | `/api/health` | Memeriksa kesiapan API SmartDooit. |
| POST | `/api/auth/login` | Menerima username dan password pembayar; menghasilkan sesi SmartDooit dan data wallet. |
| GET | `/api/me` | Mengambil wallet pembayar menggunakan sesi SmartDooit. |
| POST | `/api/qr/resolve` | Memvalidasi payload QR dan mengembalikan payment intent. |
| POST | `/api/payments` | Meneruskan permintaan pembayaran berupa QR, PIN, dan nominal opsional. |

Semua API route menggunakan base URL `VITE_SMARTDOOIT_API_URL`, yang menyertakan prefix `/api`, misalnya `http://localhost:3001/api`.

## Connector XoPay

API SmartDooit menerjemahkan route adapter ke endpoint provider berikut:

| Route SmartDooit | Endpoint XoPay | Data utama |
| --- | --- | --- |
| `POST /api/auth/login` | `POST /api/auth/login` | Username dan password; respons wallet dan token provider. |
| `GET /api/me` | `GET /api/me` | Token provider; respons wallet dan saldo IDR. |
| `POST /api/qr/resolve` | `POST /api/qr/resolve` | Payload QR; respons ID payment intent, penerima, nominal, dan waktu kedaluwarsa. |
| `POST /api/payments` | `POST /api/payments` | Payload QR, PIN, dan nominal opsional; respons transaksi, payer, dan payee. |

API service membaca `XOPAY_API_BASE_URL`, lalu menambahkan path endpoint provider. Contoh base URL: `https://<host-xopay>/api`.

## Sesi dan alur data

1. Browser mengirim login ke `POST /api/auth/login`.
2. API SmartDooit meneruskan kredensial ke XoPay. Token XoPay dienkripsi menjadi token sesi adapter; browser menerima token adapter dan menyimpannya di `sessionStorage` sebagai `smartdooit_session`.
3. Browser menyertakan token adapter dengan header `Authorization: Bearer <token>` pada permintaan terautentikasi.
4. SmartDooit mendekripsi token adapter di server dan meneruskan token XoPay ke endpoint provider. Masa berlaku sesi mengikuti expiry JWT XoPay.
5. Setelah QR dibaca, browser meminta resolusi tagihan. Halaman menampilkan penerima dan nominal sebelum pembayar mengonfirmasi.
6. Browser mengirim QR, PIN, dan nominal opsional ke route pembayaran. API SmartDooit meneruskannya ke XoPay, lalu halaman menampilkan respons sebagai struk.
7. Logout menghapus token sesi adapter dari `sessionStorage`.

Kredensial login dan PIN diproses dalam memori lalu diteruskan ke XoPay. Token provider disimpan sebagai sesi terenkripsi dan didekripsi sementara di memori API saat request terautentikasi diteruskan.

## Konfigurasi dan proses

### API SmartDooit

Variabel proses API didefinisikan di `api/.env.example`:

- `XOPAY_API_BASE_URL`: base URL provider yang berakhiran `/api`.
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

### Frontend dan deployment

- Frontend menggunakan `VITE_SMARTDOOIT_API_URL`; set nilainya pada environment frontend saat build.
- API service menggunakan variabel dari `api/.env.example`; di Railway set nilainya pada service SmartDooit API.
- Dockerfile API: `apps/smartdooit/api/Dockerfile`, dengan build context root repository.
- Dockerfile frontend meneruskan `VITE_SMARTDOOIT_API_URL` ke Vite build.
- Atur `SMARTDOOIT_CORS_ORIGINS` ke origin frontend yang digunakan, termasuk `http://localhost:5173` untuk pengembangan lokal.

XoPay tetap mengelola akun, saldo, QR, dan transaksi. Rute `/api/deposits` serta `/api/withdrawals` pada `apps/api` tetap melayani alur deposit dan withdrawal Indorax.

## Pengujian

```powershell
npm test --workspace @indoraxx/smartdooit-api
npm run typecheck --workspace @indoraxx/smartdooit-api
npm run build --workspace @indoraxx/smartdooit-api
```
