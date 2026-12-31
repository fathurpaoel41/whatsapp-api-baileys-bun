# Referensi Lengkap `curl` — WhatsApp Baileys Multi-Session API

Kumpulan perintah `curl` siap salin (*copy-paste*) untuk seluruh endpoint HTTP, SSE, dan verifikasi webhook pada gateway WhatsApp **Bun JS + Baileys v7 + Hono + PostgreSQL**.

> **Catatan:** Anda juga dapat mencoba seluruh endpoint langsung di browser lewat **Swagger UI** di `/docs` (alias `/swagger`) atau memantau sesi serta membuat API Key lewat **Web Dashboard** di `/dashboard`.

---

## Persiapan Variabel Shell

Jalankan sekali di terminal sebelum mengeksekusi contoh perintah di bawah:

```bash
export BASE_URL="http://localhost:3100"
export MASTER_API_KEY="ganti-dengan-master-api-key-dari-env"
export WA_API_KEY="wapi_live_ganti_dengan_key_yang_dibuat"
export SESSION_ID="invoo_u_101"
```

> Gunakan `MASTER_API_KEY` **hanya** untuk operasi administrasi `/api/v1/api-keys`. Untuk operasional sehari-hari (sesi, pesan, kontak, dashboard), gunakan `WA_API_KEY` (`wapi_live_...`).

---

## 1. Health Check & Dokumentasi

Endpoint publik (tidak memerlukan API Key):

```bash
# Cek status server, koneksi PostgreSQL, dan jumlah sesi aktif
curl -s "$BASE_URL/health" | jq

# Ambil spesifikasi OpenAPI 3.1 JSON
curl -s "$BASE_URL/openapi.json" | jq '.info'

# Buka Swagger UI di browser:
#   http://localhost:3100/docs
#   http://localhost:3100/swagger  (alias)
```

---

## 2. Manajemen API Key (Master Key Only)

Buat API Key khusus **untuk siapa saja** (aplikasi, tim, atau layanan berbeda) lengkap dengan metadata `owner`, `description`, dan `tenantScope`.

- Set `tenantScope: null` agar **1 API Key dapat mengelola seluruh sesi multi-tenant** (mis. semua user Invoo).
- Set `tenantScope: "crm-team"` bila ingin menandai/membatasi scope ke tenant tertentu.

### Tambah API Key Baru (`POST /api/v1/api-keys`)

```bash
# Contoh 1: API Key multi-tenant untuk Backend Invoo
curl -s -X POST "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Invoo Prod Key",
    "owner": "Invoo Backend Production",
    "description": "Digunakan oleh invoo-be untuk membuat sesi unlimited dan blast undangan seluruh user.",
    "tenantScope": null
  }' | jq

# Contoh 2: API Key untuk tim CRM / Sales
curl -s -X POST "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "CRM Sales Key",
    "owner": "Tim CRM Internal",
    "description": "Integrasi notifikasi dan follow-up prospek CRM.",
    "tenantScope": "crm"
  }' | jq
```

> **Penting:** Nilai `apiKey` plaintext (`wapi_live_...`) **hanya dikembalikan 1 kali** saat pembuatan. Simpan segera ke `.env` / secret manager aplikasi tujuan.

### Lihat Daftar API Key (`GET /api/v1/api-keys`)

```bash
curl -s "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq
```

### Perbarui Metadata / Status API Key (`PATCH /api/v1/api-keys/:id`)

Ganti `<API_KEY_ID>` dengan UUID dari response list/create:

```bash
export API_KEY_ID="00000000-0000-0000-0000-000000000000"

curl -s -X PATCH "$BASE_URL/api/v1/api-keys/$API_KEY_ID" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Invoo Prod Key v2",
    "owner": "Invoo Backend Production",
    "description": "Diperbarui untuk rotasi Q1.",
    "tenantScope": null,
    "isActive": true
  }' | jq
```

### Revoke (Nonaktifkan Sementara) API Key (`DELETE /api/v1/api-keys/:id`)

Secara default `permanent=false`, sehingga key di-soft-revoke (`isActive: false`) dan masih tersimpan di audit log database:

```bash
curl -s -X DELETE "$BASE_URL/api/v1/api-keys/$API_KEY_ID" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq
```

### Hapus Permanen API Key (`DELETE /api/v1/api-keys/:id?permanent=true`)

```bash
curl -s -X DELETE "$BASE_URL/api/v1/api-keys/$API_KEY_ID?permanent=true" \
  -H "X-Api-Key: $MASTER_API_KEY" | jq
```

---

## 3. Tambah Banyak Sesi WhatsApp & Query Sesi

Gateway mendukung **unlimited session** secara dinamis tanpa restart server. Anda juga dapat mengirim autentikasi via `Authorization: Bearer $WA_API_KEY` sebagai alternatif `X-Api-Key`.

### Masa Berlaku Sesi (`expiresIn`)

Tambahkan `expiresIn` saat create session. Masa berlaku dihitung dari waktu sesi dibuat.

| Nilai `expiresIn` | Artinya |
|---|---|
| `1h`, `3h`, `6h`, `12h`, `24h` | 1, 3, 6, 12, 24 jam (`24h` = 1 hari) |
| `2d` s.d. `30d` | 2 sampai 30 hari |
| `never` | Tanpa batas (default bila field dihilangkan) |

```bash
# Sesi sementara: berlaku 3 jam sejak dibuat
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "promo-3jam", "tenantId": "101", "expiresIn": "3h" }'
```

Perilaku saat sesi melewati masa berlaku:
- Sweep berjalan setiap **60 detik**, jadi sesi bisa aktif sampai ±1 menit setelah batas.
- Socket diputus dan `status` menjadi `EXPIRED` (`lastError`: `Session expired (expiresAt reached)`). Webhook `session.disconnected` dikirim dengan `reason: session_expired`.
- Auth tetap tersimpan dan perangkat tetap tertaut di HP, tetapi sesi tidak bisa dinyalakan lagi: `POST /restart` dan `POST /pair` mengembalikan **`409 SESSION_EXPIRED`**. Buat sesi baru untuk melanjutkan.
- Field `expiresAt` di respons sesi berisi waktu kedaluwarsa (ISO 8601), atau `null` bila `never`.

### Notifikasi ke Nomor Sendiri (`welcomeMessage`)

Isi `welcomeMessage` (maks. 1000 karakter) saat create session. Begitu nomor pertama kali tersambung, gateway mengirim teks itu **satu kali** ke nomor sesi itu sendiri.

```bash
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "promo-24jam", "expiresIn": "24h", "welcomeMessage": "Nomor ini berhasil terhubung." }'
```

### Buat Beberapa Sesi Sekaligus (`POST /api/v1/sessions`)

```bash
# Sesi 1: User Invoo #101 (Scan QR Code)
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "invoo_u_101",
    "label": "Invoo User 101 - Utama",
    "tenantId": "101",
    "authMethod": "qr",
    "webhookUrl": "https://api.invoo.id/webhooks/whatsapp",
    "webhookSecret": "secret-hmac-invoo-anda",
    "webhookEvents": [
      "session.qr",
      "session.pairing_code",
      "session.connected",
      "session.disconnected",
      "session.logged_out",
      "message.received",
      "message.sent",
      "message.status"
    ],
    "autoReconnect": true,
    "metadata": { "app": "invoo", "userId": 101 }
  }' | jq

# Sesi 2: User Invoo #102 (Pairing Code 8 Digit)
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "invoo_u_102",
    "label": "Invoo User 102 - Event Jakarta",
    "tenantId": "102",
    "authMethod": "pairing_code",
    "phoneNumber": "6281234567890",
    "webhookUrl": "https://api.invoo.id/webhooks/whatsapp",
    "webhookSecret": "secret-hmac-invoo-anda",
    "autoReconnect": true,
    "metadata": { "app": "invoo", "userId": 102 }
  }' | jq

# Sesi 3: CRM Sales 01 (Tenant Berbeda)
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "crm_sales_01",
    "label": "CS Sales Jakarta",
    "tenantId": "crm",
    "authMethod": "qr",
    "autoReconnect": true,
    "metadata": { "app": "crm", "branch": "jkt" }
  }' | jq
```

### Lihat Daftar, Filter, & Detail Sesi

Setiap item sesi yang dikembalikan juga menyertakan objek `memory` (`isActiveSocket`, `ramMb`, `stateKb`, `cachedKeys`, `queuedMessages`, `percentOfProcessRss`) untuk memantau konsumsi RAM live per sesi.

```bash
# Semua sesi
curl -s "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Filter berdasarkan tenantId
curl -s "$BASE_URL/api/v1/sessions?tenantId=101" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Filter berdasarkan tenantId dan status
curl -s "$BASE_URL/api/v1/sessions?tenantId=crm&status=CONNECTED" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Detail satu sesi
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID" \
  -H "X-Api-Key: $WA_API_KEY" | jq
```

---

## 4. Login WhatsApp (QR, Pairing Code 8 Digit, & Live SSE)

### A. QR Code (`GET /api/v1/sessions/:sessionId/qr`)

```bash
# Format JSON (string QR mentah + qrDataUrl base64)
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID/qr?format=json" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Format gambar PNG (simpan ke file lokal)
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID/qr?format=image" \
  -H "X-Api-Key: $WA_API_KEY" \
  --output "qr-${SESSION_ID}.png"

# Format HTML auto-refresh (simpan atau buka via proxy/Swagger UI karena butuh header auth)
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID/qr?format=html" \
  -H "X-Api-Key: $WA_API_KEY" \
  --output "qr-${SESSION_ID}.html"
```

### B. Pairing Code 8 Digit (`POST /api/v1/sessions/:sessionId/pair`)

Masukkan kode yang dikembalikan pada aplikasi WhatsApp HP: **Perangkat Tertaut → Tautkan Perangkat → Tautkan dengan nomor telepon**.

```bash
curl -s -X POST "$BASE_URL/api/v1/sessions/invoo_u_102/pair" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "phoneNumber": "6281234567890"
  }' | jq
```

### C. Live Event Stream via SSE (`GET /api/v1/sessions/:sessionId/events`)

```bash
curl -N "$BASE_URL/api/v1/sessions/$SESSION_ID/events" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Accept: text/event-stream"
```

Event yang dikirimkan secara real-time antara lain `status` awal, `session.qr`, `session.pairing_code`, `session.connecting`, `session.connected`, `session.disconnected`, `session.logged_out`, `message.received`, `message.sent`, `message.status`, dan `ping` berkala setiap 15 detik.

---

## 5. Kirim Pesan & Cek Nomor WhatsApp

> **Default Baru — Async Background Queue & Simulasi Mengetik Manusia**
>
> Endpoint `POST /messages/text` dan `POST /messages/media` kini secara default berjalan dalam mode:
> - **`async: true` (default)** — Pesan langsung dimasukkan ke antrean background per-sesi dan API segera merespons **HTTP `202 Accepted`** dengan `{ status: "QUEUED", queued: true }`, tanpa menahan koneksi HTTP klien. Perubahan status berikutnya (`SENT`, `DELIVERY_ACK`, `READ`, atau `FAILED`) dikirim lewat webhook / SSE dan tercatat di `GET /messages`.
> - **`simulateTyping: true` (default)** — Sebelum mengirim, gateway menjalankan **simulasi mengetik manusia multi-burst** (`available` → `composing` → diam/jeda `paused` → `composing` → diam sebentar → kirim) untuk mengurangi risiko deteksi bot.
>
> Jika aplikasi Anda membutuhkan pengiriman **synchronous** (menunggu pesan benar-benar terkirim sebelum HTTP selesai), kirim `"async": false` (respons **HTTP `201 Created`**, `{ status: "SENT", queued: false }`). Jika ingin mengirim **instan tanpa indikator mengetik**, kirim `"simulateTyping": false`.

### A. Kirim Pesan Teks (`POST /messages/text`)

```bash
# 1. Default (async background queue -> 202 Accepted, QUEUED + simulasi mengetik manusia)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/text" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Halo Budi! Berikut tautan undangan digital Anda: https://invoo.id/u/budi",
    "externalRef": "rsvp-1001"
  }'

# 2. Mode synchronous (tunggu sampai terkirim -> 201 Created, SENT)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/text" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Halo Budi! Pesan ini ditunggu sampai terkirim.",
    "externalRef": "rsvp-1001-sync",
    "async": false,
    "simulateTyping": true
  }'

# 3. Mode instan tanpa simulasi mengetik (OTP / notifikasi darurat)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/text" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Kode verifikasi Anda: 482910",
    "async": false,
    "simulateTyping": false
  }'
```

### B. Kirim Media via URL (`POST /messages/media`)

Mendukung `type`: `image`, `document`, `video`, atau `audio` (`ptt: true` untuk voice note). Sama seperti `/messages/text`, endpoint ini default ke `async: true` (`202 Accepted`, `QUEUED`) dan `simulateTyping: true`. Tambahkan `"async": false` atau `"simulateTyping": false` bila diperlukan.

```bash
# Gambar via URL (default async -> 202 Accepted)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/media" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "image",
    "mediaUrl": "https://example.com/undangan-cover.jpg",
    "caption": "Undangan Spesial untuk Anda",
    "externalRef": "rsvp-1002"
  }'

# Dokumen PDF via URL (contoh synchronous & tanpa simulasi mengetik -> 201 Created)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/media" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "type": "document",
    "mediaUrl": "https://example.com/rundown-acara.pdf",
    "mimeType": "application/pdf",
    "fileName": "rundown-acara.pdf",
    "caption": "Terlampir rundown dan denah lokasi acara.",
    "externalRef": "rsvp-1003",
    "async": false,
    "simulateTyping": false
  }'
```

### C. Kirim Media via Base64 (`POST /messages/media`)

```bash
# Encode file lokal ke base64 (macOS / Linux)
IMG_B64=$(base64 < ./undangan.png | tr -d '\n')

curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/media" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"to\": \"6281234567890\",
    \"type\": \"image\",
    \"mediaBase64\": \"$IMG_B64\",
    \"mimeType\": \"image/png\",
    \"fileName\": \"undangan.png\",
    \"caption\": \"E-ticket dan barcode kehadiran Anda.\",
    \"externalRef\": \"rsvp-1004\"
  }" | jq
```

### D. Kirim Pesan Massal / Bulk (`POST /messages/bulk`)

Mengantrekan maksimal 500 pesan per request dengan jeda acak anti-ban (`minDelayMs` – `maxDelayMs`) dan korelasi `externalRef`. Response sukses mengembalikan HTTP `202 Accepted` berisi `batchId`.

```bash
curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/messages/bulk" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "minDelayMs": 2500,
    "maxDelayMs": 6000,
    "messages": [
      {
        "to": "6281111111111",
        "text": "Halo Andi, kami mengundang Anda ke acara kami.",
        "externalRef": "rsvp-2001",
        "typingDelayMs": 1000
      },
      {
        "to": "6282222222222",
        "type": "image",
        "mediaUrl": "https://example.com/e-ticket-siti.png",
        "caption": "Halo Siti, berikut e-ticket Anda.",
        "externalRef": "rsvp-2002"
      },
      {
        "to": "6283333333333",
        "type": "document",
        "mediaUrl": "https://example.com/undangan-deni.pdf",
        "mimeType": "application/pdf",
        "fileName": "undangan-deni.pdf",
        "caption": "Halo Deni, terlampir undangan PDF Anda.",
        "externalRef": "rsvp-2003"
      }
    ]
  }' | jq
```

### E. Riwayat Pesan (`GET /messages`)

```bash
# 20 pesan terbaru
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID/messages?limit=20&offset=0" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Filter pesan keluar berdasarkan externalRef
curl -s "$BASE_URL/api/v1/sessions/$SESSION_ID/messages?direction=outbound&externalRef=rsvp-2001" \
  -H "X-Api-Key: $WA_API_KEY" | jq
```

### F. Cek Nomor Terdaftar di WhatsApp (`POST /contacts/check`)

Maksimal 50 nomor per request (disarankan sebelum melakukan blast besar):

```bash
curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/contacts/check" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "phones": ["6281234567890", "081987654321", "6280000000000"]
  }' | jq
```

---

## 6. Lifecycle Sesi & Webhook

```bash
# Perbarui URL, secret, dan event webhook khusus sesi
curl -s -X PATCH "$BASE_URL/api/v1/sessions/$SESSION_ID/webhook" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "webhookUrl": "https://api.invoo.id/webhooks/whatsapp",
    "webhookSecret": "secret-webhook-baru-anda",
    "webhookEvents": [
      "session.connected",
      "session.disconnected",
      "session.logged_out",
      "message.received",
      "message.sent",
      "message.status"
    ]
  }' | jq

# Restart socket Baileys (tanpa menghapus kredensial login)
curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/restart" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Disconnect sementara (auth tetap tersimpan di PostgreSQL)
curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/disconnect" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Logout dari WhatsApp (menghapus sesi aktif di HP & reset kredensial)
curl -s -X POST "$BASE_URL/api/v1/sessions/$SESSION_ID/logout" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Hapus sesi permanen beserta relasi DB (CASCADE)
curl -s -X DELETE "$BASE_URL/api/v1/sessions/$SESSION_ID" \
  -H "X-Api-Key: $WA_API_KEY" | jq
```

---

## 7. Monitoring & Dashboard Telemetry

Endpoint yang sama digunakan oleh Web Dashboard (`/dashboard` — tab **Ringkasan & Monitoring** dan kolom **RAM Sesi** pada **Manajemen Sesi**). Respons `overview` menyertakan objek `sessionMemory` (`processRssMb`, `serverBaselineMb`, `sessionsTotalMb`, `avgActiveSessionMb`, dan `items` per sesi).

```bash
# Ringkasan sesi, metrik pesan, RAM proses Bun/host, CPU, riwayat RAM, & RAM live per sesi
curl -s "$BASE_URL/api/v1/dashboard/overview" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Trafik pesan 24 jam terakhir (semua sesi)
curl -s "$BASE_URL/api/v1/dashboard/traffic?range=24h" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Trafik pesan 7 hari terakhir untuk 1 sesi tertentu
curl -s "$BASE_URL/api/v1/dashboard/traffic?range=7d&sessionId=$SESSION_ID" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# Optimalkan RAM manual: bersihkan cache LRU & picu Garbage Collection
curl -s -X POST "$BASE_URL/api/v1/dashboard/gc" \
  -H "X-Api-Key: $WA_API_KEY" | jq
```

> **Ultra-Compact Memory Mode & Hard Limit `500 MB`:** Dengan `bun --smol`, `WA_LOW_MEMORY_MODE=true` (zero-worker logger, `shouldSyncHistoryMessage: () => false`, abaikan status/newsletter, compact Signal/socket LRU caches berbasis PostgreSQL), dan `MAX_ENGINE_RAM_MB=500` (3-tier governor: **70%** soft trim, **85%** full cache flush + GC, **100%** hard cap admission guard / hibernasi sesi idle), `POST /api/v1/sessions` dan `POST /api/v1/sessions/:sessionId/restart` dapat mengembalikan **HTTP `503` (`ENGINE_MEMORY_LIMIT_REACHED`)** bila batas keras RAM tercapai. Pantau `maxEngineRamMb`, `engineBudgetPercent`, `engineHeadroomMb`, dan `lowMemoryMode` lewat `GET /api/v1/dashboard/overview`, atau klik **Optimalkan RAM (GC)** di `/dashboard`.

---

## 8. Contoh Verifikasi Signature Webhook (`HMAC-SHA256`)

Setiap HTTP `POST` webhook dari gateway membawa header berikut:

| Header | Contoh / Format |
| :--- | :--- |
| `X-Webhook-Event` | `message.status` |
| `X-Webhook-Session` | `invoo_u_101` |
| `X-Webhook-Timestamp` | `2026-12-31T00:16:53.000Z` (ISO string dari dispatcher) |
| `X-Webhook-Signature` | `sha256=<hex HMAC-SHA256 dari "${timestamp}.${rawBody}">` |

### Contoh TypeScript / Bun (`Bun.serve`)

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';

const WEBHOOK_SECRET = process.env.WA_WEBHOOK_SECRET ?? '';
const MAX_SKEW_MS = 5 * 60 * 1000;

function verifyWebhookSignature(
  timestamp: string | null,
  signature: string | null,
  rawBody: string,
  secret: string,
): boolean {
  if (!timestamp || !signature || !secret) return false;

  const parsedTs = Number.isNaN(Number(timestamp))
    ? Date.parse(timestamp)
    : Number(timestamp);
  if (!Number.isFinite(parsedTs) || Math.abs(Date.now() - parsedTs) > MAX_SKEW_MS) {
    return false;
  }

  const expectedHex = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  const expected = Buffer.from(`sha256=${expectedHex}`, 'utf8');
  const actual = Buffer.from(signature, 'utf8');

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

Bun.serve({
  port: 4000,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/webhooks/whatsapp') {
      const rawBody = await req.text();
      const valid = verifyWebhookSignature(
        req.headers.get('x-webhook-timestamp'),
        req.headers.get('x-webhook-signature'),
        rawBody,
        WEBHOOK_SECRET,
      );

      if (!valid) {
        return Response.json({ ok: false, error: 'Invalid signature' }, { status: 401 });
      }

      const payload = JSON.parse(rawBody);
      console.log('Webhook valid:', payload.event, payload.sessionId, payload.data);
      return Response.json({ ok: true });
    }

    return new Response('Not Found', { status: 404 });
  },
});
```

### Contoh Node.js / NestJS Guard

Aktifkan `rawBody: true` di `NestFactory.create(AppModule, { rawBody: true })` pada `main.ts`:

```typescript
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

type RawBodyRequest = Request & { rawBody?: Buffer };

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  private readonly secret: string;
  private readonly maxSkewMs = 5 * 60 * 1000;

  constructor(private readonly config: ConfigService) {
    this.secret = this.config.getOrThrow<string>('WA_WEBHOOK_SECRET');
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RawBodyRequest>();
    const timestamp = req.header('x-webhook-timestamp');
    const signature = req.header('x-webhook-signature');

    if (!timestamp || !signature || !req.rawBody) {
      throw new UnauthorizedException('Header webhook tidak lengkap');
    }

    const parsedTs = Number.isNaN(Number(timestamp))
      ? Date.parse(timestamp)
      : Number(timestamp);
    if (!Number.isFinite(parsedTs) || Math.abs(Date.now() - parsedTs) > this.maxSkewMs) {
      throw new UnauthorizedException('Timestamp webhook kedaluwarsa');
    }

    const rawBodyStr = req.rawBody.toString('utf8');
    const expectedHex = createHmac('sha256', this.secret)
      .update(`${timestamp}.${rawBodyStr}`)
      .digest('hex');
    const expected = Buffer.from(`sha256=${expectedHex}`, 'utf8');
    const actual = Buffer.from(signature, 'utf8');

    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new UnauthorizedException('Signature webhook tidak valid');
    }

    return true;
  }
}
```

---

## Dokumentasi Terkait

- [INVOO_INTEGRATION_GUIDE.md](./INVOO_INTEGRATION_GUIDE.md) — Blueprint integrasi lengkap ke Invoo (NestJS + Next.js).
- [DATABASE.md](./DATABASE.md) — Spesifikasi 5 tabel PostgreSQL, ER diagram, & setup database.
- [README.md](../README.md) — Ringkasan arsitektur & panduan setup proyek.
