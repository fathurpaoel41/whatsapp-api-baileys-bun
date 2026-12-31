const PRESERVED_JID_DOMAINS = ['@s.whatsapp.net', '@g.us', '@lid', '@newsletter'] as const;

/**
 * Normalizes a phone number string into international digit-only format.
 * Examples (defaultCountryCode = "62"):
 * - "0812-3456-7890" -> "6281234567890"
 * - "+62 812 3456 7890" -> "6281234567890"
 * - "81234567890" -> "6281234567890"
 */
export function normalizePhoneNumber(input: string, defaultCountryCode = '62'): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Phone number cannot be empty.');
  }

  let digits = trimmed.replace(/\D/g, '');
  if (!digits) {
    throw new Error(`Invalid phone number: "${input}".`);
  }

  const cc = defaultCountryCode.replace(/\D/g, '') || '62';

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = cc + digits.slice(1);
  } else if (cc === '62' && digits.startsWith('8') && digits.length >= 8 && digits.length <= 13) {
    digits = cc + digits;
  }

  if (digits.length < 8 || digits.length > 15) {
    throw new Error(
      `Invalid phone number length for "${input}" (normalized: "${digits}", expected 8-15 digits).`,
    );
  }

  return digits;
}

/**
 * Converts a phone number or existing WhatsApp JID into a valid JID string.
 * Preserves @s.whatsapp.net, @g.us, @lid, and @newsletter domains as-is.
 */
export function toUserJid(phoneOrJid: string, defaultCountryCode = '62'): string {
  const trimmed = phoneOrJid.trim();
  if (!trimmed) {
    throw new Error('Target phone number or JID cannot be empty.');
  }

  const lower = trimmed.toLowerCase();
  for (const domain of PRESERVED_JID_DOMAINS) {
    if (lower.endsWith(domain)) {
      return trimmed;
    }
  }

  const normalized = normalizePhoneNumber(trimmed, defaultCountryCode);
  return `${normalized}@s.whatsapp.net`;
}

/**
 * Extracts the phone/user digits portion before ":" or "@" from a WhatsApp JID.
 */
export function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null;
  const trimmed = jid.trim();
  if (!trimmed) return null;

  const beforeAt = trimmed.split('@')[0];
  if (!beforeAt) return null;

  const beforeDevice = beforeAt.split(':')[0];
  return beforeDevice ? beforeDevice.trim() || null : null;
}
