# Panduan Blueprint Integrasi ke Invoo (NestJS + Next.js)

> **Status: Belum Diterapkan (Blueprint Arsitektur)**
>
> Integrasi ke proyek **Invoo** (`invoo-be` NestJS dan `invoo-fe-nextjs` Next.js) **belum dilakukan** pada tahap ini. Tidak ada file di repositori Invoo yang diubah. Dokumen ini adalah blueprint siap pakai untuk tahap implementasi integrasi berikutnya.

---

## Step 0 / Step 1: Buat API Key Khusus untuk Invoo

Sebelum menghubungkan `invoo-be` ke gateway, **buat API Key khusus** agar `MASTER_API_KEY` tidak pernah disimpan di repositori atau server Invoo. Gunakan `tenantScope: null` agar **1 API Key dapat membuat sesi WhatsApp tanpa batas untuk seluruh user Invoo**.

Ada dua cara membuatnya:

1. **Via Web Dashboard (`/dashboard`)** — Login dengan `MASTER_API_KEY`, buka tab ke-4 **`API Keys`**, klik **`+ Add API`**, lalu isi:
   - **Name:** `Invoo Prod Key`
   - **Owner:** `Invoo Backend Production`
   - **Description:** `Key khusus integrasi backend Invoo untuk seluruh user.`
   - **Tenant Scope:** kosongkan (`null` = akses multi-tenant semua sesi)
   - Salin nilai `wapi_live_...` dan contoh `curl` yang hanya tampil **1 kali**.

2. **Via `curl` (`POST /api/v1/api-keys`)**:

```bash
export BASE_URL="http://localhost:3100"
export MASTER_API_KEY="ganti-dengan-master-api-key-anda"

curl -s -X POST "$BASE_URL/api/v1/api-keys" \
  -H "X-Api-Key: $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Invoo Prod Key",
    "owner": "Invoo Backend Production",
    "description": "1 key multi-tenant untuk membuat sesi unlimited seluruh user Invoo.",
    "tenantScope": null
  }' | jq
```

### Ringkasan `curl` Cepat untuk Uji Coba Integrasi

```bash
export WA_API_KEY="wapi_live_hasil_dari_langkah_di_atas"

# 1. Buat sesi untuk user Invoo #101
curl -s -X POST "$BASE_URL/api/v1/sessions" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "invoo_u_101",
    "label": "Invoo User 101",
    "tenantId": "101",
    "authMethod": "qr"
  }' | jq

# 2. Ambil QR Code JSON
curl -s "$BASE_URL/api/v1/sessions/invoo_u_101/qr?format=json" \
  -H "X-Api-Key: $WA_API_KEY" | jq

# 3. Kirim pesan teks uji coba (default async background queue -> 202 Accepted, QUEUED + simulasi mengetik manusia)
curl -i -s -X POST "$BASE_URL/api/v1/sessions/invoo_u_101/messages/text" \
  -H "X-Api-Key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "6281234567890",
    "text": "Halo! Ini uji coba integrasi Invoo.",
    "externalRef": "rsvp-1001"
  }'
# Catatan: tambahkan "async": false untuk menunggu sampai terkirim (201 Created, SENT),
# dan/atau "simulateTyping": false untuk mengirim instan tanpa simulasi mengetik.
```

> **Perilaku Default Pengiriman Pesan (`POST /messages/text` & `POST /messages/media`):**
> - Secara default **`async: true`** — pesan masuk ke antrean background per-sesi dan langsung mengembalikan **HTTP `202 Accepted`** dengan `{ status: "QUEUED", queued: true }`, sehingga backend Invoo tidak tertahan saat mengirim pesan. Status pengiriman akhir (`SENT`, `DELIVERY_ACK`, `READ`, `FAILED`) dikirim otomatis lewat webhook.
> - Secara default **`simulateTyping: true`** — gateway menjalankan **simulasi mengetik manusia multi-burst** (`available` → `composing` → jeda `paused` → `composing` → jeda `paused` → kirim).
> - Kirim **`"async": false`** jika Anda membutuhkan respons synchronous (**HTTP `201 Created`**, `{ status: "SENT", queued: false }`), dan kirim **`"simulateTyping": false`** jika butuh pengiriman instan (mis. OTP atau tes cepat).

> Referensi perintah `curl` lengkap untuk seluruh endpoint tersedia di [API_CURL_REFERENCE.md](./API_CURL_REFERENCE.md), dan uji coba interaktif langsung tersedia di **Swagger UI** (`/docs`, alias `/swagger`).

---

## Strategi Multi-Tenant Tanpa Batas

Gateway WhatsApp menggunakan `tenantId` dan `sessionId` berbasis string bebas sehingga setiap user Invoo dapat memiliki satu atau banyak nomor WhatsApp tanpa batasan teknis di gateway:

| Skema | Format `tenantId` | Format `sessionId` | Kapan Digunakan |
| :--- | :--- | :--- | :--- |
| **1 nomor per akun / EO** | `userId` (mis. `"42"`) | `invoo_u_<userId>` (mis. `invoo_u_42`) | User/WO mengelola semua undangan dari 1 nomor WA utama |
| **1 nomor per undangan** | `userId` (mis. `"42"`) | `invoo_inv_<invitationId>` (mis. `invoo_inv_108`) | Setiap acara/undangan memakai nomor WA pengirim berbeda |
| **Multi-nomor bebas** | `userId` (mis. `"42"`) | `invoo_u_<userId>_<slot>` (mis. `invoo_u_42_cs1`) | User paket tinggi yang ingin menambah banyak sesi WA sekaligus |

Untuk menampilkan daftar seluruh sesi milik user yang sedang login, Invoo Backend cukup memanggil:

```http
GET /api/v1/sessions?tenantId=<userId>
```

---

## Diagram Arsitektur

```mermaid
flowchart LR
    FE["Invoo FE (Next.js)"]
    BE["Invoo BE (NestJS + TypeORM)"]
    DB_INVOO[("PostgreSQL Invoo")]
    WA_API["WhatsApp API (Bun + Baileys v7)"]
    DB_WA[("PostgreSQL WA Gateway")]
    WA_SRV["WhatsApp Server"]

    FE <-->|"REST / SSE (JWT User)"| BE
    BE <--> DB_INVOO
    BE -->|"REST API (X-Api-Key / Bearer)"| WA_API
    WA_API -->|"Webhook + HMAC-SHA256"| BE
    WA_API <--> DB_WA
    WA_API <-->|"WebSocket Multi-Device"| WA_SRV
```

> **Penting:** Browser (`Invoo FE`) **tidak boleh** memanggil `WhatsApp API` secara langsung dengan `MASTER_API_KEY`. Selalu lewatkan melalui `Invoo BE` yang memverifikasi JWT user dan kepemilikan `tenantId` / `sessionId`.

---

## Diagram Urutan (Sequence Diagram)

Alur lengkap dari menghubungkan nomor WhatsApp hingga status tamu undangan di Invoo otomatis terbarui menjadi **Terkirim / Dibaca**:

```mermaid
sequenceDiagram
    actor User as User Invoo
    participant FE as Invoo FE (Next.js)
    participant BE as Invoo BE (NestJS)
    participant WA as WhatsApp API (Bun + Baileys)
    participant WSRV as WhatsApp Server
    actor Guest as Tamu Undangan

    User->>FE: Klik "Hubungkan WhatsApp"
    FE->>BE: POST /whatsapp/sessions (authMethod: qr | pairing_code)
    BE->>WA: POST /api/v1/sessions (tenantId=userId, sessionId=invoo_u_42)
    WA-->>BE: 201 Created (status: INITIALIZING)
    WA->>WSRV: Inisialisasi koneksi WebSocket
    WSRV-->>WA: QR Code / Pairing Code
    WA-->>BE: Webhook session.qr (atau session.pairing_code)
    FE->>BE: Polling /qr atau stream SSE status
    BE->>WA: GET /api/v1/sessions/invoo_u_42/qr?format=json
    WA-->>BE: qrDataUrl
    BE-->>FE: Tampilkan QR Code / 8 digit Pairing Code

    User->>WSRV: Scan QR / Input Pairing Code di HP
    WSRV-->>WA: Connected (handle 515 restartRequired otomatis)
    WA-->>BE: Webhook session.connected (HMAC-SHA256 verified)
    BE->>BE: Update user_whatsapp_sessions.status = CONNECTED
    FE-->>User: Status tampil "Terhubung"

    User->>FE: Klik "Blast Undangan" ke daftar tamu
    FE->>BE: POST /invitations/:id/whatsapp/blast
    BE->>WA: POST /api/v1/sessions/invoo_u_42/messages/bulk (externalRef = trans_rsvp.id)
    WA-->>BE: 202 / 200 Queued (batchId)
    loop Per tamu (delay acak anti-ban)
        WA->>WSRV: Kirim pesan undangan
        WSRV-->>WA: messageId + SERVER_ACK
        WA-->>BE: Webhook message.sent (externalRef = rsvpId)
        BE->>BE: Update trans_rsvp.wa_message_id & is_send_message = true
        WSRV-->>WA: Receipt DELIVERY_ACK / READ
        WA-->>BE: Webhook message.status (DELIVERY_ACK / READ)
        BE->>BE: Update trans_rsvp.wa_delivery_status = delivered / read
        WSRV->>Guest: Pesan masuk & dibaca tamu
    end
```

---

## Rekomendasi Perubahan Database di Invoo (PostgreSQL / TypeORM)

Proyek `invoo-be` saat ini menggunakan **TypeORM** dan memiliki tabel tamu `trans_rsvp` (entity `Rsvp` yang sudah memiliki kolom `guest_name`, `guest_phone`, dan `is_send_message`) serta `trans_broadcasts`. Berikut rekomendasi penambahan skema di sisi Invoo agar sinkron penuh dengan WhatsApp Gateway:

### 1. Tabel Baru: `user_whatsapp_sessions`

Menyimpan pemetaan kepemilikan sesi antara user/undangan Invoo dengan `session_id` di gateway.

```sql
CREATE TABLE user_whatsapp_sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  invitation_id BIGINT NULL,
  session_id VARCHAR(120) NOT NULL UNIQUE,
  label VARCHAR(120) NULL,
  phone_number VARCHAR(30) NULL,
  push_name VARCHAR(120) NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'INITIALIZING',
  auth_method VARCHAR(20) NOT NULL DEFAULT 'qr',
  last_connected_at TIMESTAMP NULL,
  last_disconnected_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_wa_sessions_user_id ON user_whatsapp_sessions (user_id);
CREATE INDEX idx_user_wa_sessions_invitation_id ON user_whatsapp_sessions (invitation_id);
```

### 2. Kolom Tambahan di Tabel Tamu (`trans_rsvp`)

Melengkapi kolom `is_send_message` yang sudah ada agar user bisa memantau status pengiriman WhatsApp per tamu secara presisi:

```sql
ALTER TABLE trans_rsvp
  ADD COLUMN IF NOT EXISTS wa_message_id VARCHAR(120) NULL,
  ADD COLUMN IF NOT EXISTS wa_delivery_status VARCHAR(30) NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS wa_sent_at TIMESTAMP NULL,
  ADD COLUMN IF NOT EXISTS wa_delivered_at TIMESTAMP NULL,
  ADD COLUMN IF NOT EXISTS wa_read_at TIMESTAMP NULL,
  ADD COLUMN IF NOT EXISTS wa_last_error TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_trans_rsvp_wa_message_id
  ON trans_rsvp (wa_message_id);
```

### 3. Mapping Status Webhook → Invoo

| Event / Status Gateway | Update `trans_rsvp.wa_delivery_status` | Kolom Tambahan |
| :--- | :--- | :--- |
| Sebelum blast | `queued` | — |
| `message.sent` | `sent` | `wa_message_id`, `is_send_message = true`, `wa_sent_at = now()` |
| `message.status` (`SERVER_ACK`) | `sent` | `wa_message_id` |
| `message.status` (`DELIVERY_ACK`) | `delivered` | `wa_delivered_at = now()` |
| `message.status` (`READ` / `PLAYED`) | `read` | `wa_read_at = now()` |
| `message.status` (`FAILED`) | `failed` | `wa_last_error` |

> Gunakan `externalRef = String(rsvp.id)` (atau format `"rsvp:<id>"` jika ingin multi-entitas) saat memanggil `/messages/text`, `/messages/media`, atau `/messages/bulk` agar webhook status langsung tahu baris tamu mana yang harus diperbarui.

---

## Contoh Environment di `invoo-be` (NestJS)

```env
WA_GATEWAY_BASE_URL=http://localhost:3100
WA_GATEWAY_API_KEY=wapi_live_xxxxxxxxxxxxxxxxxxxxxxxx
WA_WEBHOOK_PUBLIC_URL=https://api.invoo.id/webhooks/whatsapp
WA_WEBHOOK_SECRET=ganti-dengan-secret-hmac-panjang
```

> Disarankan membuat API key khusus untuk Invoo melalui `POST /api/v1/api-keys` (dengan `MASTER_API_KEY`), bukan memakai `MASTER_API_KEY` langsung di aplikasi Invoo.

---

## Contoh Kode TypeScript Siap Pakai — NestJS (`invoo-be`)

Repositori `invoo-be` sudah menggunakan `@nestjs/config` dan `axios`. Contoh berikut bisa ditempatkan di modul baru mis. `src/modules/whatsapp-gateway/`.

### 1. `whatsapp-gateway.service.ts`

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';

export interface CreateGatewaySessionDto {
  sessionId: string;
  label?: string;
  tenantId: string;
  authMethod?: 'qr' | 'pairing_code';
  metadata?: Record<string, unknown>;
}

export interface BulkInvitationMessage {
  to: string;
  text?: string;
  type?: 'image' | 'document' | 'video' | 'audio';
  mediaUrl?: string;
  caption?: string;
  fileName?: string;
  externalRef: string; // trans_rsvp.id
  typingDelayMs?: number;
}

@Injectable()
export class WhatsappGatewayService {
  private readonly logger = new Logger(WhatsappGatewayService.name);
  private readonly http: AxiosInstance;
  private readonly webhookUrl: string;
  private readonly webhookSecret: string;

  constructor(private readonly config: ConfigService) {
    const baseURL = this.config.getOrThrow<string>('WA_GATEWAY_BASE_URL');
    const apiKey = this.config.getOrThrow<string>('WA_GATEWAY_API_KEY');
    this.webhookUrl = this.config.getOrThrow<string>('WA_WEBHOOK_PUBLIC_URL');
    this.webhookSecret = this.config.getOrThrow<string>('WA_WEBHOOK_SECRET');

    this.http = axios.create({
      baseURL,
      timeout: 15_000,
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
      },
    });
  }

  async createSession(dto: CreateGatewaySessionDto) {
    const { data } = await this.http.post('/api/v1/sessions', {
      sessionId: dto.sessionId,
      label: dto.label,
      tenantId: dto.tenantId,
      authMethod: dto.authMethod ?? 'qr',
      webhookUrl: this.webhookUrl,
      webhookSecret: this.webhookSecret,
      webhookEvents: [
        'session.qr',
        'session.pairing_code',
        'session.connected',
        'session.disconnected',
        'session.logged_out',
        'message.sent',
        'message.status',
        'message.received',
      ],
      autoReconnect: true,
      metadata: dto.metadata,
    });
    return data;
  }

  async listTenantSessions(tenantId: string) {
    const { data } = await this.http.get('/api/v1/sessions', {
      params: { tenantId },
    });
    return data;
  }

  async getQrJson(sessionId: string) {
    const { data } = await this.http.get(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/qr`,
      { params: { format: 'json' } },
    );
    return data;
  }

  async requestPairingCode(sessionId: string, phoneNumber: string) {
    const { data } = await this.http.post(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/pair`,
      { phoneNumber },
    );
    return data;
  }

  async checkContacts(sessionId: string, phones: string[]) {
    const { data } = await this.http.post(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/contacts/check`,
      { phones },
    );
    return data;
  }

  async sendBulkInvitations(
    sessionId: string,
    messages: BulkInvitationMessage[],
    options?: { minDelayMs?: number; maxDelayMs?: number },
  ) {
    this.logger.log(`Queueing ${messages.length} WA messages for ${sessionId}`);
    const { data } = await this.http.post(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/bulk`,
      {
        messages,
        minDelayMs: options?.minDelayMs ?? 2500,
        maxDelayMs: options?.maxDelayMs ?? 6000,
      },
    );
    return data;
  }

  async disconnectSession(sessionId: string) {
    const { data } = await this.http.post(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/disconnect`,
    );
    return data;
  }

  async logoutSession(sessionId: string) {
    const { data } = await this.http.post(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/logout`,
    );
    return data;
  }
}
```

### 2. `webhook-signature.guard.ts` (Verifikasi `HMAC-SHA256` dengan `timingSafeEqual`)

Pastikan `rawBody: true` aktif di `NestFactory.create(AppModule, { rawBody: true })` di `main.ts` agar verifikasi signature selalu memakai byte body asli (bukan hasil re-stringify JSON).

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
  private readonly maxSkewMs = 5 * 60 * 1000; // Tolak replay > 5 menit

  constructor(private readonly config: ConfigService) {
    this.secret = this.config.getOrThrow<string>('WA_WEBHOOK_SECRET');
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RawBodyRequest>();
    const timestamp = req.header('x-webhook-timestamp');
    const signatureHeader = req.header('x-webhook-signature');

    if (!timestamp || !signatureHeader || !req.rawBody) {
      throw new UnauthorizedException('Header webhook tidak lengkap');
    }

    // Validasi selisih waktu untuk mencegah replay attack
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
    const actual = Buffer.from(signatureHeader, 'utf8');

    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new UnauthorizedException('Signature webhook tidak valid');
    }

    return true;
  }
}
```

### 3. `whatsapp-webhook.controller.ts`

```typescript
import { Body, Controller, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import { WebhookSignatureGuard } from './webhook-signature.guard';

@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  @Post()
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  async handleWebhook(
    @Headers('x-webhook-event') event: string,
    @Headers('x-webhook-session') sessionId: string,
    @Body() payload: Record<string, any>,
  ) {
    // Selalu kembalikan HTTP 200 cepat agar gateway tidak melakukan retry berlebih.
    // Untuk proses berat, lempar ke queue internal Invoo.
    switch (event) {
      case 'session.connected':
        // Update user_whatsapp_sessions.status = 'CONNECTED',
        // simpan phone_number, push_name, last_connected_at
        break;
      case 'session.disconnected':
        // Update user_whatsapp_sessions.status = 'DISCONNECTED'
        break;
      case 'session.logged_out':
        // Update user_whatsapp_sessions.status = 'LOGGED_OUT'
        break;
      case 'message.sent':
        // Korelasi payload.data.externalRef -> trans_rsvp.id
        // Set wa_message_id, is_send_message = true, wa_sent_at
        break;
      case 'message.status':
        // Map payload.data.status (SERVER_ACK / DELIVERY_ACK / READ / FAILED)
        // ke trans_rsvp.wa_delivery_status, wa_delivered_at, wa_read_at
        break;
      case 'message.received':
        // (Opsional) catat balasan RSVP otomatis dari tamu
        break;
      default:
        break;
    }

    return { ok: true, received: { event, sessionId } };
  }
}
```

---

## Contoh Alur UI di Next.js (`invoo-fe-nextjs`)

### Pola Pengambilan QR / Status Real-Time

1. **Opsi Sederhana (Polling QR setiap 3 detik)** — Paling mudah di-deploy di balik proxy/CDN tanpa masalah idle timeout SSE:
   - Panggil endpoint proxy Invoo BE `GET /whatsapp/sessions/:sessionId/qr` sampai `status === 'CONNECTED'`.
   - Tampilkan `<img src={qrDataUrl} alt="Scan QR WhatsApp" />`.
2. **Opsi Real-Time (SSE)** — Teruskan stream dari gateway `GET /api/v1/sessions/:sessionId/events` melalui endpoint NestJS `@Sse()` dengan autentikasi cookie/token user agar perubahan status langsung terasa instan tanpa polling.

### Contoh Komponen React Ringkas

```tsx
'use client';

import { useEffect, useState } from 'react';

type SessionStatus =
  | 'INITIALIZING'
  | 'QR_READY'
  | 'PAIRING_CODE_READY'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'LOGGED_OUT';

export function WhatsappConnectCard({ sessionId }: { sessionId: string }) {
  const [status, setStatus] = useState<SessionStatus>('INITIALIZING');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [phone, setPhone] = useState('');

  useEffect(() => {
    if (status === 'CONNECTED') return;

    let active = true;
    const pollQr = async () => {
      try {
        const res = await fetch(`/api/whatsapp/sessions/${sessionId}/qr`, {
          credentials: 'include',
        });
        if (!res.ok) return;
        const json = await res.json();
        const data = json.data ?? json;
        if (!active) return;
        setStatus(data.status);
        setQrDataUrl(data.qrDataUrl ?? null);
      } catch {
        // Biarkan polling berikutnya mencoba ulang
      }
    };

    pollQr();
    const timer = setInterval(pollQr, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [sessionId, status]);

  const handleRequestPairingCode = async () => {
    const res = await fetch(`/api/whatsapp/sessions/${sessionId}/pair`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: phone }),
    });
    if (res.ok) {
      const json = await res.json();
      setPairingCode((json.data ?? json).pairingCode ?? null);
      setStatus('PAIRING_CODE_READY');
    }
  };

  if (status === 'CONNECTED') {
    return (
      <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-4">
        <p className="font-medium text-emerald-800">WhatsApp terhubung dan siap blast undangan.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-lg border p-4">
      <p className="text-sm text-gray-600">Status: {status}</p>

      {qrDataUrl && (
        <div className="flex flex-col items-center gap-2">
          <img src={qrDataUrl} alt="Scan QR WhatsApp" className="h-56 w-56 rounded border" />
          <p className="text-xs text-gray-500">
            Buka WhatsApp → Perangkat Tertaut → Tautkan Perangkat
          </p>
        </div>
      )}

      <div className="border-t pt-3">
        <p className="mb-2 text-xs font-medium text-gray-700">Atau gunakan Pairing Code 8 digit:</p>
        <div className="flex gap-2">
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="6281234567890"
            className="flex-1 rounded border px-3 py-1.5 text-sm"
          />
          <button
            onClick={handleRequestPairingCode}
            className="rounded bg-black px-3 py-1.5 text-sm text-white"
          >
            Minta Kode
          </button>
        </div>
        {pairingCode && (
          <p className="mt-2 font-mono text-lg font-bold tracking-widest">{pairingCode}</p>
        )}
      </div>
    </div>
  );
}
```

---

## Checklist Sebelum Go-Live Integrasi Invoo

- [ ] Buat API key khusus untuk `invoo-be` via `POST /api/v1/api-keys` (jangan gunakan `MASTER_API_KEY`).
- [ ] Aktifkan `rawBody: true` di `invoo-be/src/main.ts` agar `WebhookSignatureGuard` dapat memverifikasi HMAC-SHA256 secara akurat.
- [ ] Tambahkan validasi kepemilikan: user A tidak boleh membaca QR, disconnect, atau mengirim pesan dari `sessionId` milik user B (cek lewat tabel `user_whatsapp_sessions`).
- [ ] Jalankan `/contacts/check` sebelum blast besar untuk meminimalkan nomor tidak aktif.
- [ ] Gunakan personalisasi teks (nama tamu, link undangan unik per tamu) dan jeda acak `minDelayMs: 2500`, `maxDelayMs: 6000` untuk menjaga reputasi nomor WhatsApp user.
- [ ] Siapkan penanganan UI ketika webhook `session.logged_out` diterima agar user langsung melihat tombol *Tautkan Ulang*.
