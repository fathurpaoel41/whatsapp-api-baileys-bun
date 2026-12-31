# Dokumentasi Database PostgreSQL

Gateway WhatsApp ini menggunakan **PostgreSQL** dengan **Drizzle ORM** dan file migrasi SQL di folder `drizzle/`. Koneksi database dirancang **lazy** sehingga server HTTP tetap bisa menyala dan melayani `/health`, `/openapi.json`, serta `/docs` meskipun database belum dikonfigurasi.

---

## Diagram Relasi (ER Diagram)

```mermaid
erDiagram
    wa_sessions ||--o{ wa_auth_keys : "menyimpan Signal & v7 keys"
    wa_sessions ||--o{ wa_messages : "mencatat pesan masuk/keluar"
    wa_sessions ||--o{ wa_webhook_deliveries : "mencatat log webhook"

    wa_api_keys {
        uuid id PK
        varchar name
        varchar owner "nullable"
        text description "nullable"
        varchar tenant_scope "nullable"
        varchar key_hash UK "SHA-256 unique"
        varchar key_prefix
        boolean is_active
        timestamptz last_used_at
        timestamptz created_at
    }

    wa_sessions {
        uuid id PK
        text session_id UK
        text label
        text tenant_id "indexed"
        text phone_number
        text jid
        text push_name
        text status "indexed"
        text auth_method
        text auth_creds "BufferJSON"
        text webhook_url
        text webhook_secret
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
        text session_id PK,FK "CASCADE"
        text key_type PK
        text key_id PK
        text key_data "BufferJSON"
        timestamptz updated_at
    }

    wa_messages {
        uuid id PK
        text session_id FK "CASCADE"
        text wa_message_id
        text remote_jid
        text participant_jid
        boolean from_me
        text direction
        text message_type
        text text_content
        jsonb media_meta
        text raw_message "BufferJSON"
        text status
        text error_message
        text external_ref "indexed"
        timestamptz message_timestamp
        timestamptz created_at
        timestamptz updated_at
    }

    wa_webhook_deliveries {
        uuid id PK
        text session_id FK "CASCADE"
        text event_name
        text target_url
        jsonb payload
        integer response_status
        text response_body
        integer attempts
        text status
        timestamptz next_retry_at
        timestamptz delivered_at
        timestamptz created_at
    }
```

> Catatan: `wa_api_keys` berdiri sendiri (tidak berelasi langsung dengan `wa_sessions`) karena API key digunakan untuk autentikasi aplikasi klien yang mengakses gateway.

---

## Spesifikasi Lengkap ke-5 Tabel

### 1. `wa_api_keys`

Menyimpan API key yang dibuat melalui `POST /api/v1/api-keys` atau tab **API Keys (`+ Add API`)** di `/dashboard` (format plaintext `wapi_live_...` hanya ditampilkan sekali saat pembuatan). Hanya hash SHA-256 yang disimpan di database.

> Migrasi metadata pemilik (`owner`, `description`, `tenant_scope`) tersedia pada file **`drizzle/0001_add_api_key_owner_metadata.sql`**.

| Kolom | Tipe | Constraint | Fungsi |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `PRIMARY KEY`, default gen UUID | Identifier unik API key |
| `name` | `varchar(100)` | `NOT NULL` | Label deskriptif (mis. `"Invoo Prod Key"`) |
| `owner` | `varchar(150)` | `NULL` | Nama pemilik, tim, atau aplikasi pengguna key (mis. `"Invoo Backend Production"`) |
| `description` | `text` | `NULL` | Catatan/tujuan penggunaan API key |
| `tenant_scope` | `varchar(100)` | `NULL` | Scope tenant opsional (`NULL` = multi-tenant / semua sesi) |
| `key_hash` | `varchar(128)` | `NOT NULL`, `UNIQUE` | Hash SHA-256 dari plaintext API key |
| `key_prefix` | `varchar(16)` | `NOT NULL` | Potongan awal key (mis. `wapi_live_ab12...`) untuk identifikasi aman di UI/log |
| `is_active` | `boolean` | `NOT NULL`, default `true` | Status aktif / nonaktif key (`false` saat soft-revoke) |
| `last_used_at` | `timestamptz` | `NULL` | Waktu terakhir key digunakan untuk request |
| `created_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu pembuatan key |

---

### 2. `wa_sessions`

Tabel induk yang merepresentasikan setiap sesi WhatsApp (multi-tenant & tanpa batas jumlah sesi).

| Kolom | Tipe | Constraint / Index | Fungsi |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `PRIMARY KEY`, default gen UUID | Internal row ID |
| `session_id` | `text` | `NOT NULL`, `UNIQUE` | ID sesi unik di URL API (mis. `invoo_u_42`, `session-1`) |
| `label` | `text` | `NULL` | Nama tampilan ramah pengguna |
| `tenant_id` | `text` | `NULL`, **Indexed** | Pengelompokan pemilik sesi (mis. `userId` Invoo) |
| `phone_number` | `text` | `NULL` | Nomor telepon terhubung (format digits internasional) |
| `jid` | `text` | `NULL` | JID WhatsApp aktif (mis. `62812xxxx:12@s.whatsapp.net`) |
| `push_name` | `text` | `NULL` | Nama profil WhatsApp akun |
| `status` | `text` | `NOT NULL`, **Indexed** | `INITIALIZING`, `QR_READY`, `PAIRING_CODE_READY`, `CONNECTING`, `CONNECTED`, `DISCONNECTED`, `LOGGED_OUT` |
| `auth_method` | `text` | `NOT NULL`, default `'qr'` | Metode autentikasi (`qr` atau `pairing_code`) |
| `auth_creds` | `text` | `NULL` | Objek `creds` Baileys diserialisasi dengan `BufferJSON.replacer` |
| `webhook_url` | `text` | `NULL` | URL tujuan webhook khusus sesi (override global) |
| `webhook_secret` | `text` | `NULL` | Secret HMAC-SHA256 khusus sesi |
| `webhook_events` | `jsonb` | `NULL` | Array nama event yang dikirim ke webhook sesi ini |
| `auto_reconnect` | `boolean` | `NOT NULL`, default `true` | Otomatis reconnect saat putus jaringan / boot |
| `metadata` | `jsonb` | `NULL` | Metadata bebas dari aplikasi klien (mis. `invitationId`, `plan`) |
| `last_connected_at` | `timestamptz` | `NULL` | Waktu koneksi berhasil terakhir |
| `last_disconnected_at` | `timestamptz` | `NULL` | Waktu koneksi terputus terakhir |
| `last_error` | `text` | `NULL` | Pesan error / disconnect reason terakhir |
| `created_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu pembuatan sesi |
| `updated_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu pembaruan terakhir |

---

### 3. `wa_auth_keys`

Pengganti file JSON per-key dari `useMultiFileAuthState` Baileys. Mendukung seluruh key type Signal dan **Baileys v7** seperti `pre-key`, `session`, `sender-key`, `sender-key-memory`, `app-state-sync-key`, `app-state-sync-version`, `message-secret`, dan `lid-mapping`.

| Kolom | Tipe | Constraint / Index | Fungsi |
| :--- | :--- | :--- | :--- |
| `session_id` | `text` | **Composite PK**, FK → `wa_sessions.session_id` `ON DELETE CASCADE` | Relasi ke sesi induk |
| `key_type` | `text` | **Composite PK** | Kategori key Baileys (mis. `pre-key`, `session`, `lid-mapping`, `message-secret`) |
| `key_id` | `text` | **Composite PK** | Identifier key dalam kategori tersebut |
| `key_data` | `text` | `NOT NULL` | Nilai key diserialisasi dengan `BufferJSON.replacer` |
| `updated_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu terakhir key diperbarui |

**Index tambahan:** `(session_id, key_type)` — mempercepat pembacaan batch key oleh auth state adapter dan operasi cleanup per tipe.

> Keuntungan `ON DELETE CASCADE`: saat sesi dihapus lewat `DELETE /api/v1/sessions/:sessionId`, seluruh key Signal/v7 ikut terhapus otomatis tanpa menyisakan data yatim (*orphan rows*).

---

### 4. `wa_messages`

Mencatat seluruh pesan masuk (`inbound`) dan keluar (`outbound`), status pengiriman, serta payload mentah untuk mekanisme retry Baileys dan dekripsi reaction/poll.

| Kolom | Tipe | Constraint / Index | Fungsi |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `PRIMARY KEY`, default gen UUID | ID internal baris pesan |
| `session_id` | `text` | `NOT NULL`, FK → `wa_sessions.session_id` `ON DELETE CASCADE` | Sesi pengirim/penerima pesan |
| `wa_message_id` | `text` | `NULL` | ID pesan asli dari WhatsApp (`key.id`) |
| `remote_jid` | `text` | `NOT NULL` | JID tujuan / pengirim (kontak atau grup) |
| `participant_jid` | `text` | `NULL` | JID anggota pengirim bila pesan berasal dari grup |
| `from_me` | `boolean` | `NOT NULL` | `true` jika dikirim oleh sesi ini |
| `direction` | `text` | `NOT NULL` | `'inbound'` atau `'outbound'` |
| `message_type` | `text` | `NOT NULL` | Jenis pesan (`text`, `image`, `document`, `video`, `audio`, dll.) |
| `text_content` | `text` | `NULL` | Isi teks atau caption pesan |
| `media_meta` | `jsonb` | `NULL` | Metadata media (`mimeType`, `fileName`, `size`, `url`, `ptt`, dll.) |
| `raw_message` | `text` | `NULL` | Pesan asli Baileys (`BufferJSON`) untuk retry `getMessage`, dekripsi poll & reaction |
| `status` | `text` | `NOT NULL` | Status pengiriman (`PENDING`, `SENT`, `SERVER_ACK`, `DELIVERY_ACK`, `READ`, `PLAYED`, `FAILED`, `RECEIVED`) |
| `error_message` | `text` | `NULL` | Detail error apabila gagal kirim |
| `external_ref` | `text` | `NULL`, **Indexed** | **Kunci korelasi eksternal** (sangat penting untuk menautkan ke ID tamu undangan Invoo, mis. `rsvp-1024`) |
| `message_timestamp` | `timestamptz` | `NULL` | Timestamp asli pesan dari server WhatsApp |
| `created_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu baris dibuat di DB |
| `updated_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu status terakhir diperbarui |

---

### 5. `wa_webhook_deliveries`

Audit log dan antrean retry pengiriman webhook ke aplikasi klien.

| Kolom | Tipe | Constraint / Index | Fungsi |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `PRIMARY KEY`, default gen UUID | ID log pengiriman webhook |
| `session_id` | `text` | `NOT NULL`, FK → `wa_sessions.session_id` `ON DELETE CASCADE` | Sesi sumber event |
| `event_name` | `text` | `NOT NULL` | Nama event (mis. `message.status`, `session.connected`) |
| `target_url` | `text` | `NOT NULL` | URL endpoint webhook tujuan |
| `payload` | `jsonb` | `NOT NULL` | Body JSON lengkap yang dikirim |
| `response_status` | `integer` | `NULL` | HTTP status code dari server tujuan (mis. `200`, `500`) |
| `response_body` | `text` | `NULL` | Potongan body balasan (untuk debugging error) |
| `attempts` | `integer` | `NOT NULL`, default `0` | Jumlah percobaan pengiriman (maks. `3`) |
| `status` | `text` | `NOT NULL` | `PENDING`, `RETRYING`, `DELIVERED`, atau `FAILED` |
| `next_retry_at` | `timestamptz` | `NULL` | Jadwal percobaan ulang berikutnya (`+1s`, `+5s`, `+15s`) |
| `delivered_at` | `timestamptz` | `NULL` | Waktu sukses terkirim (`2xx`) |
| `created_at` | `timestamptz` | `NOT NULL`, default `now()` | Waktu event dibuat |

---

## Estimasi Kapasitas & Ukuran Penyimpanan

Angka berikut adalah estimasi wajar untuk perencanaan kapasitas PostgreSQL:

| Tabel | Estimasi per Baris / Sesi | Catatan Pertumbuhan |
| :--- | :--- | :--- |
| `wa_api_keys` | ~0.5 KB / key | Sangat kecil (biasanya < 50 baris) |
| `wa_sessions` | ~3 – 8 KB / sesi | Tetap stabil per sesi (termasuk `auth_creds`) |
| `wa_auth_keys` | ~150 KB – 2 MB / sesi aktif | Tergantung jumlah kontak/grup & `lid-mapping` / `pre-key` |
| `wa_messages` | ~1.5 – 6 KB / pesan | Tumbuh linear sesuai volume pesan (terutama karena `raw_message`) |
| `wa_webhook_deliveries` | ~1 – 4 KB / event | Tumbuh paling cepat (1 pesan keluar memicu beberapa event status) |

### Contoh Simulasi Skala
- **100 sesi aktif × 1.000 pesan/sesi** (total 100.000 pesan):
  - `wa_sessions` + `wa_auth_keys`: ~100–200 MB
  - `wa_messages`: ~250–600 MB
  - `wa_webhook_deliveries` (~300.000 event tanpa pruning): ~450 MB–1.2 GB
  - **Total kasar:** ~800 MB – 2 GB (sangat ringan untuk PostgreSQL standar).

### Tips Pembersihan Data (Retention Policy)

Jalankan cron/scheduled job berkala di database produksi agar ukuran tabel log tetap ramping:

```sql
-- 1. Hapus log webhook yang sudah DELIVERED lebih dari 14 hari
DELETE FROM wa_webhook_deliveries
WHERE status = 'DELIVERED'
  AND created_at < now() - interval '14 days';

-- 2. Hapus log webhook FAILED lebih dari 30 hari (setelah ditinjau)
DELETE FROM wa_webhook_deliveries
WHERE status = 'FAILED'
  AND created_at < now() - interval '30 days';

-- 3. Kosongkan raw_message untuk pesan lama (> 30 hari) agar hemat ruang,
--    namun riwayat teks, status, dan external_ref tetap tersimpan.
UPDATE wa_messages
SET raw_message = NULL
WHERE raw_message IS NOT NULL
  AND created_at < now() - interval '30 days';

-- 4. (Opsional) Arsip/hapus pesan lama (> 180 hari) jika tidak diperlukan lagi
DELETE FROM wa_messages
WHERE created_at < now() - interval '180 days';
```

> Jangan pernah menghapus baris di `wa_auth_keys` milik sesi yang masih `CONNECTED` / `DISCONNECTED` dengan `auto_reconnect = true`, karena dapat merusak dekripsi Signal session dan memaksa user scan ulang QR.

---

## Panduan Menghubungkan Database PostgreSQL Sendiri

### Langkah 1: Buat Database Baru

Login ke PostgreSQL Anda via `psql`, pgAdmin, atau DataGrip, lalu jalankan:

```sql
CREATE DATABASE whatsapp_api_db;
```

*(Disarankan menggunakan user database khusus dengan hak akses penuh hanya ke `whatsapp_api_db` untuk produksi.)*

### Langkah 2: Atur Koneksi di `.env`

Anda dapat memilih **salah satu** dari dua cara berikut (diolah otomatis oleh `src/config/env.ts`):

#### Opsi A: Menggunakan `DATABASE_URL` (Diprioritaskan)
```env
DATABASE_URL=postgresql://user_db:password_kuat@host_db:5432/whatsapp_api_db
```
*(Untuk cloud DB seperti Neon / Supabase / RDS yang mewajibkan SSL, tambahkan `?sslmode=require` di akhir URL.)*

#### Opsi B: Menggunakan Field Terpisah `DB_*`
Kosongkan `DATABASE_URL` agar aplikasi membangun URL otomatis dari variabel `DB_*`:
```env
DATABASE_URL=
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=password_kuat
DB_NAME=whatsapp_api_db
DB_SSL=false
DB_POOL_MAX=10
```

> Catatan: `src/config/env.ts` otomatis melakukan `encodeURIComponent` untuk `DB_USER`, `DB_PASSWORD`, dan `DB_NAME`, sehingga karakter khusus di password (seperti `@`, `#`, `:`, `/`) tetap aman pada Opsi B.

### Langkah 3: Jalankan Migrasi Skema

#### Cara 1 — Otomatis dengan Bun (Direkomendasikan)
```bash
bun run db:migrate
```
Perintah ini menjalankan `src/db/migrate.ts` untuk menerapkan seluruh migrasi SQL di folder `drizzle/` secara berurutan dan idempotent.

*(Opsi pengembangan cepat tanpa membuat file migrasi baru: `bun run db:push`.)*

#### Cara 2 — Import Manual File `.sql` dari Folder `drizzle/`
Jika tim infra/DBA tidak mengizinkan aplikasi menjalankan migrasi otomatis, Anda bisa mengeksekusi file `.sql` di dalam folder `drizzle/` secara langsung:

**Via `psql`:**
```bash
for f in drizzle/*.sql; do
  echo "Applying $f ..."
  psql "postgresql://postgres:password@localhost:5432/whatsapp_api_db" -v ON_ERROR_STOP=1 -f "$f"
done
```

**Via pgAdmin / DataGrip:**
1. Buka database `whatsapp_api_db` → **Query Tool** (pgAdmin) atau **Console** (DataGrip).
2. Buka file migrasi `.sql` di folder `drizzle/` secara berurutan (mis. `0000_...sql`, `0001_...sql`, dst.).
3. Jalankan (*Execute / F5*).
4. Verifikasi 5 tabel sudah terbentuk:
   ```sql
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'public'
     AND table_name LIKE 'wa_%'
   ORDER BY table_name;
   ```

### Perilaku Lazy Connection
Saat server dijalankan (`bun run dev` / `bun run start`), koneksi PostgreSQL **tidak langsung memaksa terbuka saat import modul**. Oleh karena itu:
- Jika DB belum aktif atau kredensial belum diisi, `/health`, `/docs`, dan `/openapi.json` tetap dapat diakses normal.
- `/health` akan menginformasikan status koneksi database (mis. belum terhubung/terhubung) sehingga mudah didiagnosis oleh health probe maupun tim operasional.
- Begitu PostgreSQL siap dan env valid, endpoint `/api/v1/*` langsung dapat digunakan.

### Troubleshooting Umum
- **`password authentication failed`**: Periksa `DB_PASSWORD` / password di `DATABASE_URL` (pada Opsi A, karakter spesial wajib di-URL-encode).
- **`ECONNREFUSED`**: Pastikan service PostgreSQL menyala serta `DB_HOST` dan `DB_PORT` sesuai.
- **SSL required error (Neon/RDS/Supabase)**: Set `DB_SSL=true` (Opsi B) atau tambahkan `?sslmode=require` pada `DATABASE_URL` (Opsi A).
- **Relation `wa_sessions` does not exist**: Migrasi belum dijalankan pada database target. Jalankan `bun run db:migrate` atau import SQL dari `drizzle/`.
