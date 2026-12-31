import { describe, expect, test } from 'bun:test';
import {
  extractPhoneFromJid,
  normalizePhoneNumber,
  toUserJid,
} from '../src/utils/jid.ts';

describe('jid utils', () => {
  describe('normalizePhoneNumber', () => {
    test('normalizes common Indonesian formats to 6281234567890', () => {
      expect(normalizePhoneNumber('0812-3456-7890')).toBe('6281234567890');
      expect(normalizePhoneNumber('+62 812 3456 7890')).toBe('6281234567890');
      expect(normalizePhoneNumber('81234567890')).toBe('6281234567890');
      expect(normalizePhoneNumber('006281234567890')).toBe('6281234567890');
    });

    test('normalizes Indonesian numbers with extra whitespace and punctuation', () => {
      expect(normalizePhoneNumber('  (0812) 3456-7890  ')).toBe('6281234567890');
      expect(normalizePhoneNumber('6281234567890')).toBe('6281234567890');
    });

    test('normalizes international numbers', () => {
      expect(normalizePhoneNumber('+1 (415) 555-2671')).toBe('14155552671');
      expect(normalizePhoneNumber('0044 20 7946 0958')).toBe('442079460958');
      expect(normalizePhoneNumber('+65 8123 4567')).toBe('6581234567');
    });

    test('respects custom defaultCountryCode for leading zero numbers', () => {
      expect(normalizePhoneNumber('012-345 6789', '60')).toBe('60123456789');
      expect(normalizePhoneNumber('07700 900123', '+44')).toBe('447700900123');
    });

    test('throws on empty or non-digit phone numbers', () => {
      expect(() => normalizePhoneNumber('')).toThrow(/empty/i);
      expect(() => normalizePhoneNumber('   ')).toThrow(/empty/i);
      expect(() => normalizePhoneNumber('abc-def')).toThrow(/invalid phone number/i);
      expect(() => normalizePhoneNumber('+++')).toThrow(/invalid phone number/i);
    });

    test('throws on invalid phone number length', () => {
      expect(() => normalizePhoneNumber('12345')).toThrow(/length/i);
      expect(() => normalizePhoneNumber('0812')).toThrow(/length/i);
      expect(() => normalizePhoneNumber('1234567890123456')).toThrow(/length/i);
    });
  });

  describe('toUserJid', () => {
    test('converts raw phone numbers to @s.whatsapp.net JIDs', () => {
      expect(toUserJid('0812-3456-7890')).toBe('6281234567890@s.whatsapp.net');
      expect(toUserJid('+1 (415) 555-2671')).toBe('14155552671@s.whatsapp.net');
    });

    test('preserves existing WhatsApp JID domains', () => {
      expect(toUserJid('6281234567890@s.whatsapp.net')).toBe(
        '6281234567890@s.whatsapp.net',
      );
      expect(toUserJid('120363012345678901@g.us')).toBe('120363012345678901@g.us');
      expect(toUserJid('123456789012345@lid')).toBe('123456789012345@lid');
      expect(toUserJid('120363999888777666@newsletter')).toBe(
        '120363999888777666@newsletter',
      );
    });

    test('preserves existing domains case-insensitively and trims whitespace', () => {
      expect(toUserJid('  6281234567890@S.WHATSAPP.NET  ')).toBe(
        '6281234567890@S.WHATSAPP.NET',
      );
    });

    test('throws on empty or invalid input', () => {
      expect(() => toUserJid('')).toThrow(/empty/i);
      expect(() => toUserJid('   ')).toThrow(/empty/i);
      expect(() => toUserJid('123')).toThrow(/length/i);
    });
  });

  describe('extractPhoneFromJid', () => {
    test('extracts phone digits from JID with device suffix', () => {
      expect(extractPhoneFromJid('6281234567890:12@s.whatsapp.net')).toBe(
        '6281234567890',
      );
      expect(extractPhoneFromJid('14155552671:0@s.whatsapp.net')).toBe('14155552671');
    });

    test('extracts phone digits from plain JID', () => {
      expect(extractPhoneFromJid('6281234567890@s.whatsapp.net')).toBe('6281234567890');
      expect(extractPhoneFromJid('120363012345678901@g.us')).toBe('120363012345678901');
      expect(extractPhoneFromJid('987654321@lid')).toBe('987654321');
    });

    test('returns null for null, undefined, or empty values', () => {
      expect(extractPhoneFromJid(null)).toBeNull();
      expect(extractPhoneFromJid(undefined)).toBeNull();
      expect(extractPhoneFromJid('')).toBeNull();
      expect(extractPhoneFromJid('   ')).toBeNull();
      expect(extractPhoneFromJid('@s.whatsapp.net')).toBeNull();
      expect(extractPhoneFromJid(':12@s.whatsapp.net')).toBeNull();
    });
  });
});
