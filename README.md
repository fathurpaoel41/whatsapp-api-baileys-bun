# WhatsApp Multi-Session API (Bun JS + Baileys v7 + PostgreSQL)

Gateway HTTP & Webhook WhatsApp **multi-session dinamis tanpa batas** yang dibangun dengan **Bun JS**, **Baileys v7**, **Hono v4**, **Zod**, **OpenAPI 3.1 + Swagger UI**, dan **PostgreSQL (Drizzle ORM)**.

Cocok digunakan sebagai microservice WhatsApp mandiri untuk SaaS, aplikasi undangan digital (seperti **Invoo**), CRM, maupun sistem notifikasi internal.

---

## Keunggulan Arsitektur

- **Multi-Session Dinamis Tanpa Batas** — Tambah sesi WhatsApp baru kapan saja cukup lewat API (`POST /api/v1/sessions`) tanpa restart server atau hardcode folder `auth_info`.
- **Performa Ringan dengan Bun JS** — Menggunakan runtime Bun native ESM (`"type": "module"`) yang wajib untuk Baileys v7, startup cepat, dan penggunaan memori rendah.
- **Session Persistence di PostgreSQL** — Seluruh kredensial (`auth_creds`) dan Signal/v7 keys (`wa_auth_keys`, termasuk key type baru seperti `message-secret` dan `lid-mapping`) disimpan aman ke PostgreSQL menggunakan `BufferJSON.replacer` dan `BufferJSON.reviver`.
- **Auto-Restore & Lifecycle Andal** — Otomatis memulihkan sesi aktif saat boot (`WA_AUTO_RESTORE_ON_BOOT=true`), menangani `DisconnectReason.restartRequired` (`515`) dan `DisconnectReason.loggedOut` (`401`) dengan benar.
- **QR Code & Pairing Code 8 Digit** — Karena `printQRInTerminal` sudah dihapus di Baileys v7, QR tersedia via endpoint JSON (`qrDataUrl`), gambar PNG (`image`), halaman browser siap scan (`html`), serta opsi Pairing Code 8 digit.
- **Real-Time SSE & Webhook Terverifikasi** — Streaming event real-time lewat Server-Sent Events (`/events`) dan webhook async dengan signature **HMAC-SHA256** serta mekanisme retry otomatis hingga 3x (`1s`, `5s`, `15s`).
- **OpenAPI 3.1 & Swagger UI Interaktif** — Dokumentasi interaktif otomatis di `/docs` (alias `/swagger`) dan spesifikasi JSON di `/openapi.json`.
- **Lazy Database Connection** — Endpoint `/health`, `/docs`, dan `/openapi.json` tetap berjalan normal meskipun PostgreSQL belum dihubungkan atau sedang disiapkan.
- **Auth Fleksibel** — Mendukung `MASTER_API_KEY` (dari `.env`) maupun API key per layanan/tenant yang tersimpan di database (`wapi_live_...`).

---

## Struktur Folder Proyek

```text
whatsapp-api/
├── .env.example                 # Template konfigurasi environment
├── package.json                 # Konfigurasi ESM ("type": "module") & scripts Bun
├── tsconfig.json                # Konfigurasi TypeScript
├── drizzle/                     # File migrasi SQL PostgreSQL (siap di-migrate / import manual)
├── docs/
│   ├── API_CURL_REFERENCE.md    # Cheat sheet curl siap pakai untuk semua endpoint
│   ├── DATABASE.md              # Spesifikasi 5 tabel PostgreSQL, ER diagram, & setup DB
│   └── INVOO_INTEGRATION_GUIDE.md # Blueprint integrasi ke Invoo (NestJS + Next.js)
└── src/
    ├── index.ts                 # Entry point HTTP server (default port 3100)
    ├── config/
    │   └── env.ts               # Validasi env dengan Zod & builder DATABASE_URL
    ├── db/                      # Koneksi lazy PostgreSQL, schema Drizzle, & migrator
    ├── middleware/              # Autentikasi API Key (Master / DB-backed)
    ├── routes/                  # Route HTTP Hono & definisi OpenAPI/Swagger UI
    ├── types/
    │   └── contracts.ts         # Kontrak tipe TypeScript bersama
    ├── utils/
    │   ├── jid.ts               # Normalisasi nomor HP <-> JID WhatsApp
    │   ├── logger.ts            # Konfigurasi logger Pino
    │   └── response.ts          # Helper response JSON terstandar
    ├── webhooks/                # Dispatcher webhook HMAC-SHA256 + retry async
    └── whatsapp/                # Session manager multi-session Baileys v7 & auth store PG
```

---

## Prasyarat

- **[Bun JS](https://bun.sh/)** versi 1.2+ (disarankan 1.3+)
- **PostgreSQL** versi 14+ (lokal, Docker, Neon, Supabase, RDS, atau server mandiri)

---

## Panduan Setup dari Nol

### 1. Install Dependencies

```bash
cd whatsapp-api
bun install
```

### 2. Konfigurasi `.env`

Salin template `.env.example` menjadi `.env`:

```bash
cp .env.example .env
```

Sesuaikan nilai berikut di `.env`:

```env
# Server
PORT=3100
HOST=0.0.0.0
NODE_ENV=development
LOG_LEVEL=info

# Autentikasi API (Ganti dengan secret acak yang kuat di produksi!)
MASTER_API_KEY=ganti-dengan-secret-panjang-minimal-32-karakter

# Koneksi PostgreSQL (Opsi 1: DATABASE_URL diprioritaskan jika diisi)
DATABASE_URL=postgresql://postgres:your_password@localhost:5432/whatsapp_api_db

# Opsi 2: Field terpisah (dipakai otomatis jika DATABASE_URL dikosongkan)
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_password
DB_NAME=whatsapp_api_db
DB_SSL=false
DB_POOL_MAX=10

# Fallback Webhook Global (Opsional)
GLOBAL_WEBHOOK_URL=
GLOBAL_WEBHOOK_SECRET=

# Konfigurasi WhatsApp / Baileys
WA_BROWSER_NAME=Invoo-WhatsApp-Gateway
WA_AUTO_RESTORE_ON_BOOT=true
```

### 3. Siapkan Database & Jalankan Migrasi

Pastikan database PostgreSQL sudah dibuat (lihat detail lengkap di [docs/DATABASE.md](./docs/DATABASE.md)):

```sql
CREATE DATABASE whatsapp_api_db;
```

Lalu jalankan migrasi Drizzle:

```bash
bun run db:migrate
```

*(Jika mengubah schema, gunakan `bun run db:generate` untuk membuat file SQL baru di `drizzle/`, atau import manual file `.sql` di `drizzle/` lewat `psql` / pgAdmin / DataGrip.)*

### 4. Jalankan Server Development

```bash
bun run dev
```

Server akan berjalan di `http://localhost:3100`. Cek segera:
- Web Dashboard & Monitoring: `http://localhost:3100/dashboard` (redirect default dari `/`)
- Health Check: `http://localhost:3100/health`
- Dokumentasi Interaktif (Swagger UI): `http://localhost:3100/docs` (alias `/swagger`)
- Spesifikasi OpenAPI 3.1: `http://localhost:3100/openapi.json`

### 5. Build, Type-Check, Start Produksi, & Test

```bash
# Pengecekan tipe TypeScript
bun run type-check

# Menjalankan unit test
bun test

# Build bundle target Bun ke folder ./dist
bun run build

# Menjalankan server produksi
bun run start
```

---

## Autentikasi API

Semua endpoint `/api/v1/*` dilindungi autentikasi API Key. Kirimkan key melalui salah satu header berikut:

- `X-Api-Key: <api_key>`
- `Authorization: Bearer <api_key>`

Jenis API key:
1. **Master Key** — Nilai `MASTER_API_KEY` dari `.env`. Memiliki akses penuh termasuk manajemen API key (`/api/v1/api-keys`).
2. **DB-Backed API Key** — Key berformat `wapi_live_...` yang dibuat melalui `POST /api/v1/api-keys` (disimpan sebagai hash SHA-256 di tabel `wa_api_keys`). Cocok untuk aplikasi klien seperti Invoo BE atau microservice lain agar Master Key tidak tersebar.

> Endpoint publik yang **tidak** memerlukan API key: `GET /health`, `GET /openapi.json`, `GET /docs`, dan `GET /swagger`.

---

## Web Dashboard & Monitoring (`/dashboard`)

Proyek ini dilengkapi antarmuka web bawaan untuk memantau seluruh sesi WhatsApp, trafik pesan, dan kesehatan server secara visual tanpa perlu memasang frontend terpisah.

### Cara Mengakses & Login

1. Pastikan server berjalan (`bun run dev` atau `bun run start`).
2. Buka **`http://localhost:3100/dashboard`** di browser (mengakses `/` secara otomatis me-redirect ke `/dashboard`).
3. Login menggunakan **`MASTER_API_KEY`** dari `.env` atau DB-backed API key berformat **`wapi_live_...`**.

### Fitur Monitoring Real-Time

Dashboard melakukan **auto-refresh setiap 5 detik** dan menampilkan:
- **Ringkasan Sesi & Pesan** — Jumlah sesi aktif/terhubung serta total pesan **terkirim**, **masuk**, dan **gagal**.
- **Grafik Trafik Multi-Sesi** — Pilihan rentang waktu **`24 Jam`** atau **`7 Hari`**, dengan dua mode tampilan:
  - **Breakdown Multi-Sesi** (melihat kontribusi trafik tiap sesi secara berdampingan)
  - **Terkirim vs Masuk** (membandingkan volume outbound vs inbound)
- **Perbandingan Per Sesi** — Ringkasan performa dan total pesan untuk masing-masing sesi WhatsApp.
- **Monitoring RAM Real-Time** — Memantau penggunaan **RAM proses Bun (`RSS` & `Heap`)** dan **RAM server host** lengkap dengan riwayat pemakaian terkini.

### Tambah & Manajemen Sesi

- **Halaman `+ Tambah Sesi Baru`** — Menambah sesi WhatsApp baru secara terus-menerus tanpa restart server, mendukung penautan perangkat via **Scan QR Code** maupun **Pairing Code 8 digit**.
- **Manajemen Sesi** — Kontrol langsung untuk setiap sesi: **QR/Pairing ulang**, **Tes Kirim Pesan**, **Restart**, **Disconnect**, **Logout**, dan **Hapus** sesi.

### Tab ke-4: `API Keys (+ Add API)`

- **Kelola API Key untuk Aplikasi/Tim Mana Saja** — Tersedia tab khusus **`API Keys`** (dengan `MASTER_API_KEY`) untuk membuat API Key baru melalui form **`+ Add API`**, lengkap dengan kolom **Name**, **Owner** (menentukan API Key untuk siapa/aplikasi mana, mis. `"Invoo Backend Production"`), **Description**, dan **Tenant Scope** (`null` = akses multi-tenant semua sesi).
- **Salin Key & Contoh `curl` Sekali Tampil** — Setelah key dibuat, nilai `wapi_live_...` beserta snippet `curl` siap pakai langsung ditampilkan satu kali untuk disalin, plus aksi edit metadata, nonaktifkan (*revoke*), atau hapus permanen.

---

## Panduan Lengkap Menggunakan API via `curl`

Set variabel shell agar perintah berikutnya ringkas:

```bash
export BASE_URL="http://localhost:3100"
export API_KEY="ganti-dengan-secret-panjang-minimal-32-karakter"
```

### 1. Cek Health & Dokumentasi

```bash
curl -s "$BASE_URL/health" | jq
```

Buka dokumentasi Swagger UI di browser: `http://localhost:3100/docs` (alias `/swagger`)

### 2. Buat Sesi WhatsApp (Sesi 1, Sesi 2, Sesi 3, dst.)

Anda bisa membuat sesi baru tanpa batas dengan `sessionId` unik:

```bash
# Sesi 1 (QR Code)
curl -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "session-1",
    "label": "Admin Utama",
    "tenantId": "tenant-a",
    "authMethod": "qr",
    "webhookUrl": "https://api.example.com/webhooks/whatsapp",
    "webhookSecret": "secret-webhook-anda",
    "webhookEvents": [
      "session.qr",
      "session.connected",
      "session.disconnected",
      "session.logged_out",
      "message.received",
      "message.sent",
      "message.status"
    ],
    "autoReconnect": true,
    "metadata": { "plan": "pro", "owner": "admin" }
  }'

# Sesi 2 (Pairing Code 8 Digit)
curl -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "session-2",
    "label": "CS Penjualan",
    "tenantId": "tenant-a",
    "authMethod": "pairing_code",
    "autoReconnect": true
  }'

# Sesi 3 (Tenant Berbeda)
curl -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "session-3",
    "label": "Notifikasi Cabang B",
    "tenantId": "tenant-b",
    "authMethod": "qr"
  }'
```

### 3. Lihat Daftar & Detail Sesi

```bash
# Semua sesi
curl -s "$BASE_URL/api/v1/sessions" -H "X-Api-Key: $API_KEY" | jq

# Filter berdasarkan tenantId dan/atau status
curl -s "$BASE_URL/api/v1/sessions?tenantId=tenant-a&status=CONNECTED" \
  -H "X-Api-Key: $API_KEY" | jq

# Detail satu sesi
curl -s "$BASE_URL/api/v1/sessions/session-1" -H "X-Api-Key: $API_KEY" | jq
```

### 4. Tautkan Perangkat: Scan QR Code

Endpoint `GET /api/v1/sessions/:sessionId/qr` mendukung 3 format:

```bash
# Format JSON (string QR mentah + qrDataUrl base64)
curl -s "$BASE_URL/api/v1/sessions/session-1/qr?format=json" \
  -H "X-Api-Key: $API_KEY" | jq

# Format PNG binary (simpan ke file)
curl -s "$BASE_URL/api/v1/sessions/session-1/qr?format=image" \
  -H "X-Api-Key: $API_KEY" --output qr-session-1.png

# Format HTML (buka langsung di browser untuk scan)
# URL: http://localhost:3100/api/v1/sessions/session-1/qr?format=html
# (Gunakan browser extension / proxy auth header atau uji via Swagger UI /docs)
```

### 5. Tautkan Perangkat: Pairing Code 8 Digit

Cocok untuk user yang tidak bisa scan QR dari perangkat yang sama:

```bash
curl -X POST "$BASE_URL/api/v1/sessions/session-2/pair" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "phoneNumber": "6281234567890" }'
```

Masukkan 8 digit kode yang dikembalikan di aplikasi WhatsApp: **Perangkat Tertaut → Tautkan Perangkat → Tautkan dengan nomor telepon**.

### 6. Pantau Event Real-Time via SSE (`/events`)

```bash
curl -N "$BASE_URL/api/v1/sessions/session-1/events" \
  -H "X-Api-Key: $API_KEY" \
  -H "Accept: text/event-stream"
```

Anda akan menerima stream event real-time seperti `session.qr`, `session.pairing_code`, `session.connecting`, `session.connected`, `message.received`, `message.sent`, dan `message.status`.

### 7. Kirim Pesan Teks

```bash
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/text" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Halo! Ini pesan uji coba dari WhatsApp Gateway.",
    "externalRef": "inv-guest-101",
    "typingDelayMs": 1200,
    "quotedMessageId": ""
  }'
```

### 8. Kirim Pesan Media (`image`, `document`, `video`, `audio`)

Bisa menggunakan `mediaUrl` atau `mediaBase64`:

```bash
# Kirim gambar via URL
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "image",
    "mediaUrl": "https://example.com/undangan-cover.jpg",
    "caption": "Undangan Digital Spesial untuk Anda",
    "externalRef": "inv-guest-102"
  }'

# Kirim dokumen PDF
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "document",
    "mediaUrl": "https://example.com/panduan-acara.pdf",
    "mimeType": "application/pdf",
    "fileName": "panduan-acara.pdf",
    "caption": "Terlampir panduan lokasi acara."
  }'

# Kirim voice note (ptt: true)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "audio",
    "mediaUrl": "https://example.com/salam.ogg",
    "mimeType": "audio/ogg; codecs=opus",
    "ptt": true
  }'
```

### 9. Kirim Pesan Bulk (Antrean + Jeda Anti-Ban Acak)

```bash
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/bulk" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "minDelayMs": 2000,
    "maxDelayMs": 5000,
    "messages": [
      {
        "to": "6281111111111",
        "text": "Halo Budi, berikut undangan Anda...",
        "externalRef": "rsvp-1001"
      },
      {
        "to": "6282222222222",
        "type": "image",
        "mediaUrl": "https://example.com/e-ticket.png",
        "caption": "Halo Siti, ini e-ticket acara Anda.",
        "externalRef": "rsvp-1002"
      }
    ]
  }'
```

### 10. Riwayat Pesan & Cek Nomor WhatsApp

```bash
# Cek daftar pesan dengan filter
curl -s "$BASE_URL/api/v1/sessions/session-1/messages?limit=20&offset=0&direction=outbound&externalRef=rsvp-1001" \
  -H "X-Api-Key: $API_KEY" | jq

# Cek apakah daftar nomor terdaftar di WhatsApp
curl -X POST "$BASE_URL/api/v1/sessions/session-1/contacts/check" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "phones": ["6281234567890", "081987654321"] }'
```

### 11. Manajemen Webhook & Lifecycle Sesi

```bash
# Update webhook sesi
curl -X PATCH "$BASE_URL/api/v1/sessions/session-1/webhook" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "webhookUrl": "https://api.example.com/webhooks/wa-baru",
    "webhookSecret": "secret-baru",
    "webhookEvents": ["session.connected", "session.disconnected", "message.status"]
  }'

# Restart sesi (koneksi ulang socket Baileys tanpa menghapus auth)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/restart" -H "X-Api-Key: $API_KEY"

# Disconnect sementara (auth tetap tersimpan)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/disconnect" -H "X-Api-Key: $API_KEY"

# Logout dari WhatsApp (menghapus sesi aktif di HP & kredensial auth)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/logout" -H "X-Api-Key: $API_KEY"

# Hapus sesi permanen beserta relasi DB (CASCADE)
curl -X DELETE "$BASE_URL/api/v1/sessions/session-1" -H "X-Api-Key: $API_KEY"
```

### 12. Kelola DB-Backed API Keys (Master Key Only)

```bash
# Buat API key baru (plaintext key hanya dikembalikan 1x saat pembuatan!)
curl -X POST "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Invoo Backend Production" }'

# Daftar API key (hanya prefix & metadata, hash tidak ditampilkan)
curl -s "$BASE_URL/api/v1/api-keys" -H "X-Api-Key: $API_KEY" | jq

# Hapus / revoke API key
curl -X DELETE "$BASE_URL/api/v1/api-keys/<api_key_id>" -H "X-Api-Key: $API_KEY"
```

---

## Ringkasan Endpoint HTTP

| Method | Path | Auth | Deskripsi |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Publik | Status server & kesehatan koneksi DB |
| `GET` | `/dashboard` | Publik (UI Login) | Web Dashboard & Monitoring real-time |
| `GET` | `/openapi.json` | Publik | Spesifikasi OpenAPI 3.1 JSON |
| `GET` | `/docs` | Publik | UI dokumentasi interaktif Swagger UI |
| `GET` | `/swagger` | Publik | Alias UI dokumentasi interaktif Swagger UI |
| `GET` | `/api/v1/dashboard/overview` | API Key | Ringkasan sesi, metrik pesan, RAM proses Bun/host, & CPU |
| `GET` | `/api/v1/dashboard/traffic?range=24h\|7d&sessionId=` | API Key | Data grafik trafik multi-sesi & perbandingan per sesi |
| `POST` | `/api/v1/api-keys` | Master Key | Membuat DB-backed API key (`wapi_live_...`, opsional `owner`, `description`, `tenantScope`) |
| `GET` | `/api/v1/api-keys` | Master Key | Melihat daftar API key beserta metadata pemilik |
| `PATCH` | `/api/v1/api-keys/:id` | Master Key | Memperbarui metadata atau status aktif API key |
| `DELETE` | `/api/v1/api-keys/:id?permanent=true` | Master Key | Soft-revoke API key (default) atau hapus permanen jika `permanent=true` |
| `POST` | `/api/v1/sessions` | API Key | Membuat sesi WhatsApp baru |
| `GET` | `/api/v1/sessions?tenantId=&status=` | API Key | Daftar sesi (opsional filter) |
| `GET` | `/api/v1/sessions/:sessionId` | API Key | Detail status sesi |
| `GET` | `/api/v1/sessions/:sessionId/qr?format=json\|image\|html` | API Key | Ambil QR Code sesi |
| `POST` | `/api/v1/sessions/:sessionId/pair` | API Key | Minta Pairing Code 8 digit |
| `GET` | `/api/v1/sessions/:sessionId/events` | API Key | Stream event real-time (SSE) |
| `POST` | `/api/v1/sessions/:sessionId/restart` | API Key | Restart koneksi sesi |
| `POST` | `/api/v1/sessions/:sessionId/disconnect` | API Key | Putus koneksi sementara |
| `POST` | `/api/v1/sessions/:sessionId/logout` | API Key | Logout perangkat & reset kredensial |
| `PATCH` | `/api/v1/sessions/:sessionId/webhook` | API Key | Perbarui konfigurasi webhook sesi |
| `DELETE` | `/api/v1/sessions/:sessionId` | API Key | Hapus sesi & data terkait (CASCADE) |
| `POST` | `/api/v1/sessions/:sessionId/messages/text` | API Key | Kirim pesan teks |
| `POST` | `/api/v1/sessions/:sessionId/messages/media` | API Key | Kirim gambar/dokumen/video/audio |
| `POST` | `/api/v1/sessions/:sessionId/messages/bulk` | API Key | Antrekan pesan massal dengan jeda acak |
| `GET` | `/api/v1/sessions/:sessionId/messages` | API Key | Riwayat pesan (`limit`, `offset`, `externalRef`, `direction`) |
| `POST` | `/api/v1/sessions/:sessionId/contacts/check` | API Key | Cek registrasi nomor WhatsApp |

---

## Webhook Events & Keamanan

### Daftar Event
- `session.qr` — QR baru tersedia untuk di-scan
- `session.pairing_code` — Pairing code 8 digit dihasilkan
- `session.connecting` — Socket sedang menghubungkan
- `session.connected` — Sesi berhasil terhubung ke WhatsApp
- `session.disconnected` — Sesi terputus (sementara atau error jaringan)
- `session.logged_out` — Perangkat di-logout (`401`), perlu scan/pair ulang
- `message.received` — Pesan masuk diterima
- `message.sent` — Pesan keluar berhasil dikirim ke server WhatsApp
- `message.status` — Perubahan status pengiriman (`SERVER_ACK`, `DELIVERY_ACK`, `READ`, `PLAYED`, dll.)

### Header Keamanan Webhook
Setiap HTTP `POST` webhook menyertakan header:

| Header | Contoh / Format |
| :--- | :--- |
| `X-Webhook-Event` | `message.status` |
| `X-Webhook-Session` | `session-1` |
| `X-Webhook-Timestamp` | `1735603200000` (epoch ms atau ISO timestamp sesuai payload) |
| `X-Webhook-Signature` | `sha256=<HMAC-SHA256 hex dari "${timestamp}.${rawBody}">` |

### Kebijakan Retry
Pengiriman webhook dijalankan **secara asynchronous** agar tidak memblokir event loop socket Baileys. Jika endpoint target gagal atau timeout (non-2xx), sistem melakukan retry otomatis hingga **3 kali** dengan jeda **`1s`, `5s`, dan `15s`**, dan mencatat seluruh percobaan ke tabel `wa_webhook_deliveries`.

---

## Catatan Penting Baileys v7 di Bun JS

1. **Wajib ESM (`"type": "module"`)** — Baileys v7 sudah sepenuhnya ESM. Jangan jalankan dalam mode CommonJS.
2. **Serialisasi `BufferJSON` wajib** — Kredensial Signal & state auth mengandung `Uint8Array`/`Buffer`. Selalu gunakan `BufferJSON.replacer` saat menyimpan ke kolom `text` PostgreSQL dan `BufferJSON.reviver` saat membacanya kembali.
3. **Key Type Baru di v7** — Baileys v7 menyimpan key tambahan seperti `message-secret` dan `lid-mapping` (pemetaan LID ↔ PN). Skema `wa_auth_keys` bersifat dinamis (`key_type` text) sehingga mendukung seluruh key type v7 dan masa depan.
4. **Penanganan `515 restartRequired` & `401 loggedOut`** — Setelah scan QR/pairing berhasil, WhatsApp sering memutus koneksi dengan kode `515` (`DisconnectReason.restartRequired`) yang **wajib** di-reconnect otomatis agar sesi menjadi `CONNECTED`. Sebaliknya, kode `401` (`DisconnectReason.loggedOut`) **tidak boleh** di-reconnect otomatis — bersihkan kredensial dan tandai sesi `LOGGED_OUT`.
5. **`printQRInTerminal` Dihapus di v7** — Gunakan endpoint `/api/v1/sessions/:sessionId/qr?format=json|image|html` atau event SSE/webhook `session.qr`.
6. **Raw Message untuk Retry & Dekripsi** — Kolom `wa_messages.raw_message` menyimpan payload pesan dengan `BufferJSON` agar `getMessage` dapat membantu Baileys menangani permintaan retry pesan, dekripsi reaction, dan polling.
7. **Praktik Anti-Ban** —
   - Set `markOnlineOnConnect: false` agar nomor tidak terlihat selalu online seperti bot.
   - Gunakan jeda acak (`minDelayMs` / `maxDelayMs`) pada `/messages/bulk` dan `typingDelayMs` yang wajar.
   - Cek validitas nomor dengan `/contacts/check` sebelum melakukan blast besar.
   - Hindari mengirim pesan massal identik dalam jumlah besar dari nomor WhatsApp yang baru dibuat.

---

## Dokumentasi Terkait

- [docs/API_CURL_REFERENCE.md](./docs/API_CURL_REFERENCE.md) — Referensi `curl` siap salin untuk seluruh endpoint HTTP, SSE, dan verifikasi webhook.
- [docs/DATABASE.md](./docs/DATABASE.md) — Spesifikasi 5 tabel PostgreSQL, ER diagram, estimasi kapasitas, & panduan koneksi DB sendiri.
- [docs/INVOO_INTEGRATION_GUIDE.md](./docs/INVOO_INTEGRATION_GUIDE.md) — Blueprint arsitektur integrasi ke Invoo (NestJS + Next.js).
