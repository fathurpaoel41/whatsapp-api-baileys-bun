import { expect, test } from 'bun:test';
import sharp from 'sharp';

// Baileys memuat keduanya secara opsional: tanpa paket ini pesan tetap terkirim,
// tetapi diam-diam tanpa preview link.
test('dependensi preview link terpasang', async () => {
  const { getPreviewFromContent } = await import('link-preview-js');
  const info = await getPreviewFromContent({
    url: 'https://contoh.test/',
    status: 200,
    headers: { 'content-type': 'text/html' },
    data: '<meta property="og:title" content="Undangan"><meta property="og:image" content="https://contoh.test/a.jpg">',
  });
  expect(info).toMatchObject({ title: 'Undangan', images: ['https://contoh.test/a.jpg'] });

  const thumb = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  expect(thumb.length).toBeGreaterThan(0);
});
