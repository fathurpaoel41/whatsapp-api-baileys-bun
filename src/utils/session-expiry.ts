// Pilihan masa berlaku sesi saat create session. "never" = tanpa batas (default).
// 24h = 1 hari, jadi tidak ada opsi "1d" terpisah.
export const SESSION_EXPIRY_OPTIONS = [
  '1h',
  '3h',
  '6h',
  '12h',
  '24h',
  '2d',
  '3d',
  '4d',
  '5d',
  '6d',
  '7d',
  '8d',
  '9d',
  '10d',
  '11d',
  '12d',
  '13d',
  '14d',
  '15d',
  '16d',
  '17d',
  '18d',
  '19d',
  '20d',
  '21d',
  '22d',
  '23d',
  '24d',
  '25d',
  '26d',
  '27d',
  '28d',
  '29d',
  '30d',
  'never',
] as const;

export type SessionExpiryOption = (typeof SESSION_EXPIRY_OPTIONS)[number];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Mengubah pilihan expiry menjadi waktu kedaluwarsa absolut. null = tanpa batas.
// ponytail: dihitung dari waktu pembuatan sesi (bukan dari saat QR di-scan).
export function resolveSessionExpiresAt(
  option: SessionExpiryOption | undefined,
  now: number = Date.now(),
): Date | null {
  if (!option || option === 'never') return null;

  const match = /^(\d+)([hd])$/.exec(option);
  if (!match) throw new Error(`Unsupported expiresIn "${option}"`);

  const amount = Number(match[1]);
  const unitMs = match[2] === 'h' ? HOUR_MS : DAY_MS;
  return new Date(now + amount * unitMs);
}
