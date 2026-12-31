# WhatsApp Multi-Session API (Bun JS + Baileys v7 + PostgreSQL)

Gateway HTTP & Webhook WhatsApp **multi-session dinamis tanpa batas** yang dibangun dengan **Bun JS**, **Baileys v7**, **Hono v4**, **Zod**, **OpenAPI 3.1 + Swagger UI**, dan **PostgreSQL (Drizzle ORM)**.

Cocok digunakan sebagai microservice WhatsApp mandiri untuk SaaS, aplikasi undangan digital (seperti **Invoo**), CRM, maupun sistem notifikasi internal.

---

## Keunggulan Arsitektur

- **Multi-Session Dinamis Tanpa Batas** — Tambah sesi WhatsApp baru kapan saja cukup lewat API (`POST /api/v1/sessions`) tanpa restart server atau hardcode folder `auth_info`.
- **Performa Ringan dengan Bun JS (`bun --smol`)** — Menggunakan runtime Bun native ESM (`"type": "module"`) yang wajib untuk Baileys v7, startup cepat, dan jejak memori rendah dengan **3-Tier `500 MB` RAM Governor**.
- **Session Persistence di PostgreSQL** — Seluruh kredensial (`auth_creds`) dan Signal/v7 keys (`wa_auth_keys`, termasuk key type baru seperti `message-secret` dan `lid-mapping`) disimpan aman ke PostgreSQL menggunakan `BufferJSON.replacer` dan `BufferJSON.reviver` secara batch (`chunk 400`).
- **Auto-Restore & Lifecycle Andal** — Otomatis memulihkan sesi aktif saat boot (`WA_AUTO_RESTORE_ON_BOOT=true`), menangani `DisconnectReason.restartRequired` (`515`) dan `DisconnectReason.loggedOut` (`401`) dengan benar.
- **QR Code & Pairing Code 8 Digit** — Karena `printQRInTerminal` sudah dihapus di Baileys v7, QR tersedia via endpoint JSON (`qrDataUrl`), gambar PNG (`image`), halaman browser siap scan (`html`), serta opsi Pairing Code 8 digit.
- **Antrean Async & Simulasi Mengetik Manusia** — Pengiriman pesan default berjalan di background (`202 Accepted`, `QUEUED`) dengan antrean serial per sesi dan simulasi presence multi-burst (`available` -> `composing` -> `paused` -> `composing` -> `paused`) agar natural dan ramah anti-ban.
- **Real-Time SSE & Webhook Terverifikasi** — Streaming event real-time lewat Server-Sent Events (`/events`) dan webhook async dengan signature **HMAC-SHA256** serta mekanisme retry otomatis hingga 3x (`1s`, `5s`, `15s`).
- **OpenAPI 3.1 & Swagger UI Interaktif** — Dokumentasi interaktif otomatis di `/docs` (alias `/swagger`) dan spesifikasi JSON di `/openapi.json`.
- **Lazy Database Connection** — Endpoint `/health`, `/docs`, dan `/openapi.json` tetap berjalan normal meskipun PostgreSQL belum dihubungkan atau sedang disiapkan.
- **Auth Fleksibel** — Mendukung `MASTER_API_KEY` (dari `.env`) maupun DB-backed API key per layanan/tenant yang tersimpan di database (`wapi_live_...`).

---

## Struktur Folder Proyek

```text
whatsapp-api/
├── .env.example                            # Template konfigurasi environment
├── drizzle.config.ts                       # Konfigurasi Drizzle Kit
├── package.json                            # Konfigurasi ESM ("type": "module") & scripts Bun
├── tsconfig.json                           # Konfigurasi TypeScript
├── drizzle/                                # File migrasi SQL PostgreSQL
│   ├── 0000_initial_whatsapp_api.sql       # Schema awal 5 tabel utama
│   └── 0001_add_api_key_owner_metadata.sql # Kolom owner, description, tenant_scope
├── docs/
│   ├── API_CURL_REFERENCE.md               # Cheat sheet curl siap pakai untuk semua endpoint
│   ├── DATABASE.md                         # Spesifikasi 5 tabel PostgreSQL & setup DB
│   └── INVOO_INTEGRATION_GUIDE.md          # Blueprint integrasi ke Invoo (NestJS + Next.js)
├── public/
│   └── dashboard/                          # Web Dashboard & Monitoring bawaan
│       ├── index.html                      # Layout utama UI Dashboard
│       ├── styles.css                      # Stylesheet Dashboard
│       └── app.js                          # Logika UI, grafik trafik, & auto-refresh 5 detik
├── src/
│   ├── index.ts                            # Entry point HTTP server (default port 3100)
│   ├── app.ts                              # Perakitan Hono app, middleware, & mounting route
│   ├── config/
│   │   └── env.ts                          # Validasi env dengan Zod & builder DATABASE_URL
│   ├── db/
│   │   ├── client.ts                       # Koneksi lazy PostgreSQL (postgres.js + Drizzle)
│   │   ├── migrate.ts                      # Runner migrasi Drizzle
│   │   └── schema.ts                       # Definisi 5 tabel Drizzle ORM
│   ├── middleware/
│   │   └── auth.ts                         # Autentikasi API Key (Master / DB-backed)
│   ├── openapi/
│   │   └── spec.ts                         # Definisi spesifikasi OpenAPI 3.1
│   ├── routes/
│   │   ├── api-keys.routes.ts              # CRUD DB-backed API keys (Master Key only)
│   │   ├── dashboard.routes.ts             # API overview, traffic multi-sesi, & GC manual
│   │   ├── dashboard-ui.routes.ts          # Serving aset statis Web Dashboard (/dashboard)
│   │   ├── health.routes.ts                # Endpoint /health, /openapi.json, /docs, /swagger
│   │   ├── messages.routes.ts              # Kirim teks/media/bulk, riwayat pesan, cek nomor
│   │   └── sessions.routes.ts              # Lifecycle sesi, QR, pairing, SSE, webhook
│   ├── services/
│   │   └── metrics.service.ts              # Kolektor metrik RAM proses Bun, host, & CPU
│   ├── types/
│   │   └── contracts.ts                    # Kontrak tipe TypeScript bersama
│   ├── utils/
│   │   ├── jid.ts                          # Normalisasi nomor HP <-> JID WhatsApp
│   │   ├── logger.ts                       # Zero-worker inline formatter Pino
│   │   └── response.ts                     # Helper response JSON terstandar
│   └── whatsapp/
│       ├── event-bus.ts                    # Event bus internal untuk stream SSE
│       ├── postgres-auth-state.ts          # Auth store Baileys v7 di PostgreSQL (batch 400)
│       ├── session-manager.ts              # Registry multi-sesi, queue, typing, & RAM Governor
│       ├── session-memory.ts               # TTL-LRU cache & atribusi RAM per sesi
│       └── webhook-dispatcher.ts           # Dispatcher webhook HMAC-SHA256 + 3x retry
└── tests/
    ├── api.test.ts                         # Pengujian integrasi route HTTP API
    ├── baileys-serialization.test.ts       # Pengujian BufferJSON & auth store
    ├── dashboard.test.ts                   # Pengujian metrik overview, traffic, & GC
    ├── jid.test.ts                         # Pengujian normalisasi JID & nomor HP
    └── typing-and-memory.test.ts           # Pengujian simulasi mengetik & cache/memori sesi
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
# Mendukung DB_USERNAME atau DB_USER (DB_USERNAME diprioritaskan)
DB_HOST=localhost
DB_PORT=5432
DB_USERNAME=postgres
DB_USER=postgres
DB_PASSWORD=your_password
DB_NAME=whatsapp_api_db
DB_SSL=false
DB_POOL_MAX=4

# Fallback Webhook Global (Opsional)
GLOBAL_WEBHOOK_URL=
GLOBAL_WEBHOOK_SECRET=

# Konfigurasi WhatsApp / Baileys
WA_BROWSER_NAME=Invoo-WhatsApp-Gateway
WA_AUTO_RESTORE_ON_BOOT=true

# Ultra-Compact Memory Mode & Hard RAM Cap (disarankan: true + bun --smol)
WA_LOW_MEMORY_MODE=true
MAX_ENGINE_RAM_MB=500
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

Server akan berjalan dengan `bun --smol run --watch src/index.ts` di `http://localhost:3100`. Cek segera:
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

# Menjalankan server produksi (bun --smol)
bun run start
```

### 6. Deploy Otomatis ke Server (GitHub Actions)

Push ke `master` menjalankan `.github/workflows/deploy.yml`: type-check, test, kirim file lewat SSH, migrasi database, lalu reload PM2. Jika test atau migrasi gagal, versi lama tetap berjalan.

Persiapan, cukup sekali:

1. Isi secret di **Settings > Secrets and variables > Actions**: `SSH_PRIVATE_KEY`, `SSH_HOST`, `SSH_USERNAME`, dan `DISCORD_WEBHOOK_URL` (opsional).
2. Di server, pastikan ada `pm2`, `rsync`, `curl`, dan `unzip`. Bun dipasang otomatis di folder aplikasi.
3. Buat database, lalu buat `/var/www/html/wa-api.invoo.id/.env` dari `.env.example`. `MASTER_API_KEY` wajib diisi nilai acak.
4. Pasang `nginx.conf.example` di Nginx untuk domain `wa-api.invoo.id`, sesuaikan path sertifikatnya, lalu `sudo nginx -t && sudo systemctl reload nginx`. DNS sudah tercakup wildcard `*.invoo.id`.

`HOST`, `PORT`, dan `NODE_ENV` di server diatur `ecosystem.config.cjs` (`127.0.0.1:3100`), bukan `.env`.

> Jangan pakai database yang sama untuk server dan laptop. Keduanya akan memulihkan sesi WhatsApp yang sama dan saling memutuskan koneksi.

---

## Autentikasi API

Semua endpoint `/api/v1/*` dilindungi autentikasi API Key. Kirimkan key melalui salah satu header berikut:

- `X-Api-Key: <api_key>`
- `Authorization: Bearer <api_key>`

Jenis API key:
1. **Master Key** — Nilai `MASTER_API_KEY` dari `.env`. Memiliki akses penuh termasuk manajemen API key (`/api/v1/api-keys`).
2. **DB-Backed API Key** — Key berformat `wapi_live_...` yang dibuat melalui `POST /api/v1/api-keys` (disimpan sebagai hash SHA-256 di tabel `wa_api_keys`). Cocok untuk aplikasi klien seperti Invoo BE, CRM, atau microservice lain agar Master Key tidak tersebar.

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
- **Monitoring RAM Real-Time & Per Sesi** — Memantau penggunaan **RAM proses Bun (`RSS` & `Heap`)**, **RAM server host**, **baseline RAM server**, **budget & headroom terhadap `MAX_ENGINE_RAM_MB` (`500 MB`)**, serta **pemakaian RAM live per sesi** (`ramMb`, `stateKb`, `cachedKeys`, `queuedMessages`, `percentOfProcessRss`) di tab **Ringkasan & Monitoring** dan kolom **RAM Sesi** pada **Manajemen Sesi**. Dilengkapi tombol **Optimalkan RAM (GC)** yang memanggil `POST /api/v1/dashboard/gc`.

### Tambah & Manajemen Sesi

- **Halaman `+ Tambah Sesi Baru`** — Menambah sesi WhatsApp baru secara terus-menerus tanpa restart server, mendukung penautan perangkat via **Scan QR Code** maupun **Pairing Code 8 digit**.
- **Alur UX Setelah Scan QR** — Begitu QR berhasil ter-scan, status berpindah ke **`CONNECTING`**, dashboard otomatis mengarahkan pengguna kembali ke daftar sesi dengan notifikasi progres, lalu menampilkan **toast** begitu sesi berstatus **`CONNECTED`**.
- **Manajemen Sesi** — Kontrol langsung untuk setiap sesi: **QR/Pairing ulang**, **Tes Kirim Pesan**, **Restart**, **Disconnect**, **Logout**, dan **Hapus** sesi.

### Tab ke-4: `API Keys (+ Add API)`

- **Kelola API Key untuk Aplikasi/Tim Mana Saja** — Tersedia tab khusus **`API Keys`** (dengan `MASTER_API_KEY`) untuk membuat API Key baru melalui form **`+ Add API`**, lengkap dengan kolom **Name**, **Owner** (menentukan API Key untuk siapa/aplikasi mana, mis. `"Invoo Backend Production"`), **Description**, dan **Tenant Scope** (`null` = akses multi-tenant semua sesi).
- **Salin Key & Contoh `curl` Sekali Tampil** — Setelah key dibuat, nilai `wapi_live_...` beserta snippet `curl` siap pakai langsung ditampilkan satu kali untuk disalin, plus aksi edit metadata, nonaktifkan (*revoke*), atau hapus permanen.

---

## Panduan Lengkap Menggunakan API via `curl`

Set variabel shell agar perintah berikutnya ringkas:

```bash
export BASE_URL="http://localhost:3100"
export MASTER_API_KEY="ganti-dengan-secret-panjang-minimal-32-karakter"
# Setelah membuat API key khusus aplikasi pada langkah 2, simpan di variabel ini:
export API_KEY="$MASTER_API_KEY"
```

### 1. Cek Health & Dokumentasi

```bash
# Status server & koneksi PostgreSQL
curl -s "$BASE_URL/health" | jq

# Spesifikasi OpenAPI 3.1 (JSON)
curl -s "$BASE_URL/openapi.json" | jq '.info'
```

Buka dokumentasi interaktif Swagger UI di browser:
- `http://localhost:3100/docs`
- `http://localhost:3100/swagger` (alias)

### 2. Buat API Key Khusus Aplikasi / Klien (`+ Add API`)

Endpoint `/api/v1/api-keys` hanya dapat diakses menggunakan **`MASTER_API_KEY`**. Nilai `apiKey` berformat `wapi_live_...` hanya ditampilkan **satu kali** saat pembuatan.

```bash
# Buat API key baru untuk aplikasi klien
curl -X POST "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Invoo Backend Production",
    "owner": "Tim Backend Invoo",
    "description": "API key untuk pengiriman undangan digital & OTP WhatsApp.",
    "tenantScope": "tenant-a"
  }' | jq

# Setelah dibuat, Anda bisa memakai key klien tersebut untuk endpoint sesi/pesan:
export API_KEY="wapi_live_ganti_dengan_key_yang_baru_dibuat"

# Daftar seluruh API key (hanya prefix & metadata, hash tidak ditampilkan)
curl -s "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq

# Perbarui metadata atau status aktif API key
curl -X PATCH "$BASE_URL/api/v1/api-keys/<api_key_id>" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "owner": "Tim Platform Invoo",
    "description": "Akses multi-tenant semua sesi produksi.",
    "tenantScope": null,
    "isActive": true
  }' | jq

# Soft-revoke API key (default: isActive -> false, data tetap tersimpan untuk audit)
curl -X DELETE "$BASE_URL/api/v1/api-keys/<api_key_id>" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq

# Hapus API key secara permanen dari PostgreSQL
curl -X DELETE "$BASE_URL/api/v1/api-keys/<api_key_id>?permanent=true" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq
```

### 3. Buat Banyak Sesi WhatsApp (`session-1`, `session-2`, `session-3`, dst.)

Anda bisa membuat sesi baru tanpa batas dengan `sessionId` unik tanpa restart server:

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
  }' | jq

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
  }' | jq

# Sesi 3 (Tenant Berbeda)
curl -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "session-3",
    "label": "Notifikasi Cabang B",
    "tenantId": "tenant-b",
    "authMethod": "qr"
  }' | jq
```

### 4. Lihat Daftar & Detail Sesi (beserta objek `memory` penggunaan RAM per sesi)

Setiap item sesi menyertakan objek `memory` (`isActiveSocket`, `ramMb`, `stateKb`, `cachedKeys`, `queuedMessages`, `percentOfProcessRss`).

```bash
# Semua sesi beserta metrik RAM per sesi
curl -s "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $API_KEY" | jq

# Filter berdasarkan tenantId dan/atau status
curl -s "$BASE_URL/api/v1/sessions?tenantId=tenant-a&status=CONNECTED" \
  -H "X-Api-Key: $API_KEY" | jq

# Detail satu sesi (termasuk objek memory)
curl -s "$BASE_URL/api/v1/sessions/session-1" \
  -H "X-Api-Key: $API_KEY" | jq
```

Contoh potongan objek `memory` pada response sesi:

```json
{
  "sessionId": "session-1",
  "status": "CONNECTED",
  "memory": {
    "isActiveSocket": true,
    "ramMb": 14.82,
    "stateKb": 38.4,
    "cachedKeys": 42,
    "queuedMessages": 0,
    "percentOfProcessRss": 9.15
  }
}
```

### 5. Tautkan Perangkat: Scan QR Code

Endpoint `GET /api/v1/sessions/:sessionId/qr` mendukung 3 format: `json`, `image`, dan `html`.

```bash
# Format JSON (string QR mentah + qrDataUrl base64)
curl -s "$BASE_URL/api/v1/sessions/session-1/qr?format=json" \
  -H "X-Api-Key: $API_KEY" | jq

# Format PNG binary (simpan ke file)
curl -s "$BASE_URL/api/v1/sessions/session-1/qr?format=image" \
  -H "X-Api-Key: $API_KEY" --output qr-session-1.png

# Format HTML (bisa disimpan ke file .html atau dibuka via Swagger UI /docs)
curl -s "$BASE_URL/api/v1/sessions/session-1/qr?format=html" \
  -H "X-Api-Key: $API_KEY" --output qr-session-1.html
```

### 6. Tautkan Perangkat: Pairing Code 8 Digit

Cocok untuk user yang tidak bisa scan QR dari perangkat yang sama:

```bash
curl -X POST "$BASE_URL/api/v1/sessions/session-2/pair" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "phoneNumber": "6281234567890" }' | jq
```

Masukkan 8 digit kode yang dikembalikan di aplikasi WhatsApp: **Perangkat Tertaut -> Tautkan Perangkat -> Tautkan dengan nomor telepon**.

### 7. Pantau Event Real-Time via SSE (`/events`)

```bash
curl -N "$BASE_URL/api/v1/sessions/session-1/events" \
  -H "X-Api-Key: $API_KEY" \
  -H "Accept: text/event-stream"
```

Anda akan menerima stream event real-time seperti `session.qr`, `session.pairing_code`, `session.connecting`, `session.connected`, `message.received`, `message.sent`, dan `message.status`.

### 8. Kirim Pesan Teks

> **Default Pengiriman (`POST /messages/text` & `POST /messages/media`):** Secara default keduanya berjalan dengan **antrean background async (`async: true` -> HTTP `202 Accepted`, `{ status: "QUEUED", queued: true }`)** dan **simulasi mengetik manusia multi-burst (`simulateTyping: true`: `available` -> `composing` -> jeda `paused` -> `composing` -> jeda `paused` -> kirim)**. Kirim `"async": false` jika ingin menunggu sampai benar-benar terkirim (**HTTP `201 Created`**, `{ status: "SENT", queued: false }`), atau `"simulateTyping": false` untuk kirim instan tanpa indikator mengetik.

```bash
# Default: async background queue (202 Accepted, QUEUED) + simulasi mengetik manusia
curl -i -X POST "$BASE_URL/api/v1/sessions/session-1/messages/text" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Halo! Ini pesan uji coba dari WhatsApp Gateway.",
    "externalRef": "inv-guest-101"
  }'

# Synchronous & instan (201 Created, SENT) tanpa simulasi mengetik
curl -i -X POST "$BASE_URL/api/v1/sessions/session-1/messages/text" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Kode verifikasi Anda: 482910",
    "async": false,
    "simulateTyping": false
  }'
```

### 9. Kirim Pesan Media (`image`, `document`, `video`, `audio` via URL/base64)

Bisa menggunakan `mediaUrl` maupun `mediaBase64`. Default juga menggunakan `async: true` (`202 Accepted`, `QUEUED`) dan `simulateTyping: true`; kirim `"async": false` atau `"simulateTyping": false` bila diperlukan:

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
  }' | jq

# Kirim dokumen PDF via URL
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
  }' | jq

# Kirim video via URL
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "video",
    "mediaUrl": "https://example.com/teaser-undangan.mp4",
    "mimeType": "video/mp4",
    "caption": "Cuplikan singkat acara kami."
  }' | jq

# Kirim voice note / audio (ptt: true) via URL
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "audio",
    "mediaUrl": "https://example.com/salam.ogg",
    "mimeType": "audio/ogg; codecs=opus",
    "ptt": true
  }' | jq

# Kirim gambar via mediaBase64 (tanpa hosting URL eksternal)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/messages/media" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "image",
    "mediaBase64": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
    "mimeType": "image/png",
    "fileName": "qr-checkin.png",
    "caption": "QR Code check-in tamu."
  }' | jq
```

### 10. Kirim Pesan Bulk (Antrean + Jeda Anti-Ban Acak)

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
  }' | jq
```

### 11. Riwayat Pesan & Cek Nomor WhatsApp

```bash
# Cek daftar pesan dengan filter
curl -s "$BASE_URL/api/v1/sessions/session-1/messages?limit=20&offset=0&direction=outbound&externalRef=rsvp-1001" \
  -H "X-Api-Key: $API_KEY" | jq

# Cek apakah daftar nomor terdaftar di WhatsApp
curl -X POST "$BASE_URL/api/v1/sessions/session-1/contacts/check" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "phones": ["6281234567890", "081987654321"] }' | jq
```

### 12. Manajemen Webhook & Lifecycle Sesi

```bash
# Update webhook sesi
curl -X PATCH "$BASE_URL/api/v1/sessions/session-1/webhook" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "webhookUrl": "https://api.example.com/webhooks/wa-baru",
    "webhookSecret": "secret-baru",
    "webhookEvents": ["session.connected", "session.disconnected", "message.status"]
  }' | jq

# Restart sesi (koneksi ulang socket Baileys tanpa menghapus auth)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/restart" \
  -H "X-Api-Key: $API_KEY" | jq

# Disconnect sementara (auth tetap tersimpan di PostgreSQL)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/disconnect" \
  -H "X-Api-Key: $API_KEY" | jq

# Logout dari WhatsApp (menghapus sesi aktif di HP & kredensial auth)
curl -X POST "$BASE_URL/api/v1/sessions/session-1/logout" \
  -H "X-Api-Key: $API_KEY" | jq

# Hapus sesi permanen beserta relasi DB (CASCADE)
curl -X DELETE "$BASE_URL/api/v1/sessions/session-1" \
  -H "X-Api-Key: $API_KEY" | jq
```

### 13. Monitoring Dashboard, Trafik Multi-Sesi, & Optimalkan RAM (GC)

Endpoint monitoring yang juga dipakai oleh Web Dashboard `/dashboard`:

```bash
# Ringkasan sesi, pesan, RAM proses Bun/host, budget engine, CPU, & sessionMemory per sesi
curl -s "$BASE_URL/api/v1/dashboard/overview" \
  -H "X-Api-Key: $API_KEY" | jq

# Trafik pesan 24 jam terakhir (semua sesi)
curl -s "$BASE_URL/api/v1/dashboard/traffic?range=24h" \
  -H "X-Api-Key: $API_KEY" | jq

# Trafik pesan 7 hari terakhir untuk satu sesi spesifik
curl -s "$BASE_URL/api/v1/dashboard/traffic?range=7d&sessionId=session-1" \
  -H "X-Api-Key: $API_KEY" | jq

# Bersihkan cache in-memory & picu Garbage Collection manual
curl -X POST "$BASE_URL/api/v1/dashboard/gc" \
  -H "X-Api-Key: $API_KEY" | jq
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
| `GET` | `/api/v1/dashboard/overview` | API Key | Ringkasan sesi, metrik pesan, RAM proses Bun/host, budget engine, CPU, & `sessionMemory` per sesi |
| `GET` | `/api/v1/dashboard/traffic?range=24h\|7d&sessionId=` | API Key | Data grafik trafik multi-sesi & perbandingan per sesi |
| `POST` | `/api/v1/dashboard/gc` | API Key | Bersihkan cache in-memory & picu Garbage Collection (`beforeRssMb`, `afterRssMb`, `freedMb`, `flushedCaches`) |
| `POST` | `/api/v1/api-keys` | Master Key | Membuat DB-backed API key (`wapi_live_...`, opsional `owner`, `description`, `tenantScope`) |
| `GET` | `/api/v1/api-keys` | Master Key | Melihat daftar API key beserta metadata pemilik |
| `PATCH` | `/api/v1/api-keys/:id` | Master Key | Memperbarui metadata atau status aktif API key |
| `DELETE` | `/api/v1/api-keys/:id?permanent=true` | Master Key | Soft-revoke API key (default) atau hapus permanen jika `permanent=true` |
| `POST` | `/api/v1/sessions` | API Key | Membuat sesi WhatsApp baru |
| `GET` | `/api/v1/sessions?tenantId=&status=` | API Key | Daftar sesi (opsional filter) beserta metrik RAM `memory` per sesi |
| `GET` | `/api/v1/sessions/:sessionId` | API Key | Detail status sesi beserta metrik RAM `memory` |
| `GET` | `/api/v1/sessions/:sessionId/qr?format=json\|image\|html` | API Key | Ambil QR Code sesi |
| `POST` | `/api/v1/sessions/:sessionId/pair` | API Key | Minta Pairing Code 8 digit |
| `GET` | `/api/v1/sessions/:sessionId/events` | API Key | Stream event real-time (SSE) |
| `POST` | `/api/v1/sessions/:sessionId/restart` | API Key | Restart koneksi sesi |
| `POST` | `/api/v1/sessions/:sessionId/disconnect` | API Key | Putus koneksi sementara |
| `POST` | `/api/v1/sessions/:sessionId/logout` | API Key | Logout perangkat & reset kredensial |
| `PATCH` | `/api/v1/sessions/:sessionId/webhook` | API Key | Perbarui konfigurasi webhook sesi |
| `DELETE` | `/api/v1/sessions/:sessionId` | API Key | Hapus sesi & data terkait (CASCADE) |
| `POST` | `/api/v1/sessions/:sessionId/messages/text` | API Key | Kirim pesan teks (default `async: true` -> `202 QUEUED`, `simulateTyping: true`; opsi `async: false` -> `201 SENT`) |
| `POST` | `/api/v1/sessions/:sessionId/messages/media` | API Key | Kirim gambar/dokumen/video/audio via URL/base64 (default `async: true` -> `202 QUEUED`, `simulateTyping: true`; opsi `async: false` -> `201 SENT`) |
| `POST` | `/api/v1/sessions/:sessionId/messages/bulk` | API Key | Antrekan pesan massal dengan jeda acak |
| `GET` | `/api/v1/sessions/:sessionId/messages` | API Key | Riwayat pesan (`limit`, `offset`, `externalRef`, `direction`) |
| `POST` | `/api/v1/sessions/:sessionId/contacts/check` | API Key | Cek registrasi nomor WhatsApp |

---

## Contoh Output Narrative Console Logging

Pada mode `NODE_ENV=development`, logger ([src/utils/logger.ts](./src/utils/logger.ts)) menggunakan **zero-worker inline formatter** (tanpa worker thread `pino-pretty`, menghemat sekitar `25-35 MB` RAM). Setiap baris menggunakan format waktu lokal `HH:MM:SS.mmm`, tag naratif `[TAG]`, dan metadata ringkas `key=value` setelah pemisah `|`. Aktivitas polling rutin ditekan ke level `DEBUG` agar terminal tetap bersih pada `LOG_LEVEL=info`.

```text
[08:12:01.142] INFO : [SESSION] Membuka koneksi socket WhatsApp... | sessionId=session-1 waVersion=2.3000.1021 lowMemory=true
[08:12:02.405] INFO : [QR] QR Code baru siap dipindai dari aplikasi WhatsApp | sessionId=session-1
[08:12:14.088] INFO : [CONNECTING] Scan/Pairing terdeteksi! Sedang sinkronisasi perangkat, mohon tunggu... | sessionId=session-1
[08:12:14.612] INFO : [CONNECTING] Pairing diterima (515), menyambung ulang socket dalam 500ms... | sessionId=session-1
[08:12:15.130] INFO : [CONNECTING] Sedang menyambungkan ke server WhatsApp... | sessionId=session-1
[08:12:16.418] INFO : [AUTH-DB] Batch Signal auth keys tersimpan ke PostgreSQL | sessionId=session-1 upserted=400 deleted=0 durationMs=42
[08:12:17.204] INFO : [CONNECTED] Sesi WhatsApp AKTIF & siap mengirim/menerima pesan! | sessionId=session-1 phoneNumber=6281234567890 pushName="Invoo Admin" jid=6281234567890@s.whatsapp.net
[08:13:05.019] INFO : [MSG-QUEUE] Pesan masuk antrean background | sessionId=session-1 queueId=q_9f3a2c1b to=6281987654321@s.whatsapp.net type=text preview="Halo! Ini pesan uji coba dari WhatsApp Gateway." pendingQueue=1 externalRef=inv-guest-101
[08:13:05.022] INFO : [MSG-PROCESS] Memulai proses pengiriman pesan dari antrean... | sessionId=session-1 queueId=q_9f3a2c1b to=6281987654321@s.whatsapp.net type=text preview="Halo! Ini pesan uji coba dari WhatsApp Gateway."
[08:13:05.024] INFO : [TYPING] Membuka chat & jeda baca awal sebelum mengetik... | sessionId=session-1 to=6281987654321@s.whatsapp.net preReadPauseMs=920 bursts=2
[08:13:05.948] INFO : [TYPING] Simulasi manusia: sedang mengetik... | sessionId=session-1 to=6281987654321@s.whatsapp.net step=1/2 mode=composing durationMs=1840
[08:13:07.792] INFO : [TYPING] Simulasi manusia: diam/jeda sebentar di tengah mengetik... | sessionId=session-1 to=6281987654321@s.whatsapp.net step=1/2 pauseMs=760
[08:13:08.555] INFO : [TYPING] Simulasi manusia: sedang mengetik... | sessionId=session-1 to=6281987654321@s.whatsapp.net step=2/2 mode=composing durationMs=1420
[08:13:09.980] INFO : [TYPING] Simulasi manusia: berhenti mengetik, jeda sebentar sebelum klik kirim... | sessionId=session-1 to=6281987654321@s.whatsapp.net step=2/2 pauseMs=510
[08:13:10.695] INFO : [MSG-SENT] Pesan berhasil dikirim ke WhatsApp! | sessionId=session-1 messageId=3EB0C7F2A19D4E88 to=6281987654321@s.whatsapp.net type=text preview="Halo! Ini pesan uji coba dari WhatsApp Gateway." externalRef=inv-guest-101
[08:13:11.412] INFO : [MSG-STATUS] Status pesan diperbarui -> DELIVERY_ACK | sessionId=session-1 messageId=3EB0C7F2A19D4E88 to=6281987654321@s.whatsapp.net status=DELIVERY_ACK externalRef=inv-guest-101
[08:13:11.688] INFO : [WEBHOOK] Webhook berhasil dikirim | sessionId=session-1 event=message.status targetUrl=https://api.example.com/webhooks/whatsapp status=200
[08:13:24.104] INFO : [MSG-IN] Pesan WhatsApp baru diterima! | sessionId=session-1 from=6281987654321 pushName="Budi Santoso" type=conversation preview="Terima kasih, undangan sudah diterima!" messageId=ACE129384756
[08:15:00.215] INFO : [RAM-GOV] Tier 1: memangkas cache sesi terlama (soft trim) | reason=periodic rssMb=356.4 limitMb=500 evicted=38
[08:15:18.044] WARN : [RAM-GOV] Tier 2: mengosongkan seluruh cache + GC agresif | reason=periodic rssMb=431.2 limitMb=500 flushed=124
[08:15:25.910] WARN : [RAM-GOV] Tier 3: menolak sesi baru karena batas RAM tercapai | reason=admission rssMb=489.6 limitMb=500
[08:15:40.008] INFO : [RAM-GOV] Optimasi RAM manual selesai | beforeRssMb=412.5 afterRssMb=184.2 freedMb=228.3 flushedCaches=96
```

*(Untuk menampilkan log detail seperti polling dashboard atau `[AUTH-DB] Update Signal auth keys` berukuran kecil `< 10` key, ubah `LOG_LEVEL=debug` di `.env`.)*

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
| `X-Webhook-Timestamp` | `2026-12-31T00:50:26.123Z` (ISO timestamp) |
| `X-Webhook-Signature` | `sha256=<HMAC-SHA256 hex dari "${timestamp}.${rawBody}">` |

### Kebijakan Retry
Pengiriman webhook dijalankan **secara asynchronous** agar tidak memblokir event loop socket Baileys. Jika endpoint target gagal atau timeout (`10s`, non-2xx), sistem melakukan retry otomatis hingga **3 kali** dengan jeda **`1s`, `5s`, dan `15s`**, dan mencatat seluruh percobaan ke tabel `wa_webhook_deliveries`.

---

## Catatan Penting Baileys v7 di Bun JS

1. **Wajib ESM (`"type": "module"`)** — Baileys v7 sudah sepenuhnya ESM. Jangan jalankan dalam mode CommonJS.
2. **Serialisasi `BufferJSON` wajib** — Kredensial Signal & state auth mengandung `Uint8Array`/`Buffer`. Selalu gunakan `BufferJSON.replacer` saat menyimpan ke kolom `text` PostgreSQL dan `BufferJSON.reviver` saat membacanya kembali.
3. **Key Type Baru di v7** — Baileys v7 menyimpan key tambahan seperti `message-secret` dan `lid-mapping` (pemetaan LID <-> PN). Skema `wa_auth_keys` bersifat dinamis (`key_type` text) sehingga mendukung seluruh key type v7 dan masa depan.
4. **Penanganan `515 restartRequired` & `401 loggedOut`** — Setelah scan QR/pairing berhasil, WhatsApp sering memutus koneksi dengan kode `515` (`DisconnectReason.restartRequired`) yang **wajib** di-reconnect otomatis agar sesi menjadi `CONNECTED`. Sebaliknya, kode `401` (`DisconnectReason.loggedOut`) **tidak boleh** di-reconnect otomatis — bersihkan kredensial dan tandai sesi `LOGGED_OUT`.
5. **`printQRInTerminal` Dihapus di v7** — Gunakan endpoint `/api/v1/sessions/:sessionId/qr?format=json|image|html` atau event SSE/webhook `session.qr`.
6. **Raw Message untuk Retry & Dekripsi** — Kolom `wa_messages.raw_message` menyimpan payload pesan dengan `BufferJSON` agar `getMessage` dapat membantu Baileys menangani permintaan retry pesan, dekripsi reaction, dan polling.
7. **Praktik Anti-Ban** —
   - Set `markOnlineOnConnect: false` agar nomor tidak terlihat selalu online seperti bot.
   - Gunakan jeda acak (`minDelayMs` / `maxDelayMs`) pada `/messages/bulk` dan biarkan `simulateTyping: true` aktif untuk percakapan natural.
   - Cek validitas nomor dengan `/contacts/check` sebelum melakukan blast besar.
   - Hindari mengirim pesan massal identik dalam jumlah besar dari nomor WhatsApp yang baru dibuat.

---

## Ultra-Compact Memory Mode (`bun --smol`) & Batas Keras `500 MB` RAM

Gateway dirancang tetap hemat memori untuk dijalankan di VPS kecil maupun container berkapasitas terbatas:

- **`bun --smol`** — Menjalankan runtime Bun dalam mode jejak memori rendah agar garbage collector lebih agresif mengembalikan memori yang tidak terpakai ke OS.
- **`WA_LOW_MEMORY_MODE=true`** — Mengaktifkan optimasi internal otomatis:
  - **Zero-worker logger** (tanpa worker thread `pino-pretty` di memori).
  - **`shouldSyncHistoryMessage: () => false`** agar Baileys tidak mengunduh/menumpuk riwayat chat lama ke RAM.
  - Mengabaikan broadcast **status & newsletter** untuk menekan lonjakan memori.
  - **Compact Signal & socket LRU caches** (`MeasuredSignalCacheStore` & `CompactSocketCache`) karena seluruh kredensial dan state auth tersimpan aman di PostgreSQL (`wa_auth_keys`).
- **`MAX_ENGINE_RAM_MB=500` (3-Tier Memory Governor)**:
  - **Tier 1 (`>= 350 MB` / 70%)** — Soft trim 50% cache sesi terlama + GC ringan.
  - **Tier 2 (`>= 425 MB` / 85%)** — Flush 100% cache sementara LRU + sync GC agresif.
  - **Tier 3 (`>= 488 MB` admission headroom / `> 500 MB` periodic)** — Menolak pembuatan/restart sesi baru dengan HTTP **`503` (`ENGINE_MEMORY_LIMIT_REACHED`)** atau menghibernasi sesi paling lama idle guna mencegah *Out-Of-Memory (OOM)*.
- **Kompaksi Manual** — Gunakan tombol **Optimalkan RAM (GC)** di `/dashboard` atau panggil **`POST /api/v1/dashboard/gc`**.

---

## Visualisasi Alur & Arsitektur Sistem (Mermaid.js)

### Diagram 1 — Arsitektur Multi-Session Gateway

```mermaid
flowchart LR
    subgraph Clients["Client Apps"]
        INVOO["Invoo / CRM"]
        DASH["Web Dashboard (/dashboard)"]
        SWAGGER["Swagger UI (/docs)"]
    end

    subgraph Gateway["WhatsApp API Gateway (Bun --smol)"]
        AUTH["Auth Middleware (MASTER_API_KEY & wapi_live_...)"]
        HTTP["Hono HTTP & SSE Server"]
        subgraph Manager["SessionManager"]
            REG["Multi-Session Registry"]
            QUEUE["Per-Session Send Queue"]
            GOV["3-Tier 500MB RAM Governor"]
        end
        WH["Webhook Dispatcher (HMAC-SHA256 + 3x Retry)"]
    end

    subgraph Storage["PostgreSQL (Drizzle ORM)"]
        DB_KEYS["wa_api_keys"]
        DB_SESS["wa_sessions"]
        DB_AUTH["wa_auth_keys (Batch 400)"]
        DB_MSG["wa_messages"]
        DB_WH["wa_webhook_deliveries"]
    end

    WA["WhatsApp Multi-Device Servers (Baileys v7)"]
    TARGET["Client Webhook Endpoints"]

    INVOO --> AUTH
    DASH --> AUTH
    SWAGGER --> AUTH
    AUTH --> HTTP
    HTTP --> Manager
    AUTH -.-> DB_KEYS

    REG <--> DB_SESS
    REG <--> DB_AUTH
    QUEUE <--> DB_MSG
    REG <--> WA
    QUEUE --> WA

    REG --> WH
    WA --> REG
    WH --> DB_WH
    WH --> TARGET
```

### Diagram 2 — Alur Integrasi & Penautan Sesi Baru

```mermaid
sequenceDiagram
    actor Admin as Admin / Client App
    participant API as Hono API Gateway
    participant DB as PostgreSQL
    participant SM as SessionManager
    participant WA as WhatsApp Server
    participant HP as Aplikasi WhatsApp di HP
    participant DASH as Dashboard / Webhook

    Admin->>API: POST /api/v1/api-keys (MASTER_API_KEY)
    API->>DB: Simpan hash SHA-256 ke wa_api_keys
    API-->>Admin: 201 Created (wapi_live_...)

    Admin->>API: POST /api/v1/sessions (authMethod="qr")
    API->>DB: Insert baris baru di wa_sessions
    API->>SM: startSession("session-1")
    SM->>WA: Buka socket Baileys v7
    WA-->>SM: Emit QR string
    SM->>DB: Update status = QR_READY
    SM-->>DASH: Event session.qr (SSE & Webhook)

    Admin->>API: GET /api/v1/sessions/session-1/qr?format=image
    API-->>Admin: QR Code siap dipindai

    HP->>WA: Pengguna scan QR Code
    WA-->>SM: Disconnect 515 (restartRequired)
    SM->>DB: Update status = CONNECTING
    SM-->>DASH: Notifikasi CONNECTING ("Mohon tunggu...")
    SM->>WA: Reconnect socket otomatis (500ms)

    WA-->>SM: Sinkronisasi Signal Pre-Keys
    SM->>DB: Batch upsert wa_auth_keys (chunk 400)
    WA-->>SM: connection = "open"
    SM->>DB: Update status = CONNECTED & auth_creds
    SM-->>DASH: Webhook session.connected & Toast Dashboard
```

### Diagram 3 — Alur Pengiriman Pesan Background & Simulasi Mengetik Manusia

```mermaid
sequenceDiagram
    actor Client as Client App
    participant API as Hono API (/messages/text)
    participant Q as Per-Session Serial Queue
    participant DB as PostgreSQL (wa_messages)
    participant WA as WhatsApp Server
    participant WH as Webhook Dispatcher

    Client->>API: POST /api/v1/sessions/session-1/messages/text
    API->>Q: Enqueue job pesan (async=true default)
    API-->>Client: 202 Accepted (<20ms, status="QUEUED", queued=true)

    Q->>DB: Simpan status SENDING
    Q->>WA: sendPresenceUpdate("available") - jeda baca awal
    Q->>WA: sendPresenceUpdate("composing") - burst 1
    Q->>WA: sendPresenceUpdate("paused") - diam di tengah
    Q->>WA: sendPresenceUpdate("composing") - burst 2
    Q->>WA: sendPresenceUpdate("paused") - jeda sebelum kirim
    Q->>WA: sock.sendMessage(...)
    WA-->>Q: Message ID & SERVER_ACK
    Q->>DB: Update status = SENT & raw_message

    WA-->>Q: Receipt DELIVERY_ACK / READ
    Q->>DB: Update status pesan terbaru
    Q->>WH: Emit event message.status (externalRef)
    WH->>Client: POST Webhook (X-Webhook-Signature: sha256=...)
```

### Diagram 4 — Siklus Status Sesi & Alur 3-Tier `500 MB` Memory Governor

**Siklus Status Sesi (`stateDiagram-v2`):**

```mermaid
stateDiagram-v2
    [*] --> INITIALIZING : POST /api/v1/sessions
    INITIALIZING --> QR_READY : authMethod = qr
    INITIALIZING --> PAIRING_CODE_READY : POST /pair (8 digit)
    QR_READY --> CONNECTING : QR di-scan (515 restartRequired)
    PAIRING_CODE_READY --> CONNECTING : Kode dimasukkan di HP
    CONNECTING --> CONNECTED : connection = open
    CONNECTING --> DISCONNECTED : Koneksi gagal / timeout
    CONNECTED --> DISCONNECTED : Koneksi putus / POST /disconnect
    DISCONNECTED --> CONNECTING : Auto-reconnect / POST /restart
    CONNECTED --> LOGGED_OUT : 401 loggedOut / POST /logout
    QR_READY --> LOGGED_OUT : POST /logout
    LOGGED_OUT --> INITIALIZING : Scan / Pairing ulang
    DISCONNECTED --> [*] : DELETE /sessions/:id
    LOGGED_OUT --> [*] : DELETE /sessions/:id
```

**Alur 3-Tier `500 MB` Memory Governor (`flowchart TD`):**

```mermaid
flowchart TD
    START["Cek RSS Proses Bun (Periodic / Admission)"] --> CHECK{"Evaluasi RAM terhadap MAX_ENGINE_RAM_MB (500 MB)"}

    CHECK -->|"< 350 MB (< 70%)"| T0["Normal: Socket & Cache Berjalan Standar"]
    CHECK -->|">= 350 MB (70% - Soft Limit)"| T1["Tier 1: Soft Trim 50% Cache Sesi Terlama + GC Ringan"]
    T1 --> CHECK2{"RSS masih >= 425 MB?"}
    CHECK2 -->|"Tidak"| T0
    CHECK2 -->|"Ya (>= 85%)"| T2["Tier 2: Flush 100% Cache Sementara + Sync GC Agresif"]
    CHECK -->|">= 425 MB (85% - High Limit)"| T2

    T2 --> CHECK3{"Jenis Pemicu & RSS"}
    CHECK3 -->|"Admission >= 488 MB (headroom 12 MB)"| T3A["Tier 3A: Tolak Sesi Baru (HTTP 503 ENGINE_MEMORY_LIMIT_REACHED)"]
    CHECK3 -->|"Periodic > 500 MB (Hard Cap)"| T3B["Tier 3B: Hibernasi Sesi Paling Lama Idle (status = DISCONNECTED)"]
    CHECK3 -->|"RSS kembali aman"| T0
```

### Diagram 5 — Relasi Tabel Database PostgreSQL

```mermaid
erDiagram
    wa_api_keys {
        uuid id PK
        varchar name
        varchar owner
        text description
        varchar tenant_scope
        varchar key_hash UK
        varchar key_prefix
        boolean is_active
        timestamptz last_used_at
        timestamptz created_at
    }

    wa_sessions {
        uuid id PK
        varchar session_id UK
        varchar label
        varchar tenant_id
        varchar phone_number
        varchar jid
        varchar push_name
        varchar status
        varchar auth_method
        text auth_creds
        text webhook_url
        varchar webhook_secret
        jsonb webhook_events
        boolean auto_reconnect
        jsonb metadata
        timestamptz last_connected_at
        timestamptz last_disconnected_at
        text last_error
        timestamptz created_at
        timestamptz updated_at
    }

    wa_auth_keys {
        varchar session_id PK, FK
        varchar key_type PK
        varchar key_id PK
        text key_data
        timestamptz updated_at
    }

    wa_messages {
        uuid id PK
        varchar session_id FK
        varchar wa_message_id
        varchar remote_jid
        varchar participant_jid
        boolean from_me
        varchar direction
        varchar message_type
        text text_content
        jsonb media_meta
        text raw_message
        varchar status
        text error_message
        varchar external_ref
        timestamptz message_timestamp
        timestamptz created_at
        timestamptz updated_at
    }

    wa_webhook_deliveries {
        uuid id PK
        varchar session_id FK
        varchar event_name
        text target_url
        jsonb payload
        integer response_status
        text response_body
        integer attempts
        varchar status
        timestamptz next_retry_at
        timestamptz delivered_at
        timestamptz created_at
    }

    wa_sessions ||--o{ wa_auth_keys : "session_id (CASCADE)"
    wa_sessions ||--o{ wa_messages : "session_id (CASCADE)"
    wa_sessions ||--o{ wa_webhook_deliveries : "session_id (CASCADE)"
```

---

## Dokumentasi Terkait

- [docs/API_CURL_REFERENCE.md](./docs/API_CURL_REFERENCE.md) — Referensi `curl` siap salin untuk seluruh endpoint HTTP, SSE, dan verifikasi webhook.
- [docs/DATABASE.md](./docs/DATABASE.md) — Spesifikasi 5 tabel PostgreSQL, ER diagram, estimasi kapasitas, & panduan koneksi DB sendiri.
- [docs/INVOO_INTEGRATION_GUIDE.md](./docs/INVOO_INTEGRATION_GUIDE.md) — Blueprint arsitektur integrasi ke Invoo (NestJS + Next.js).
