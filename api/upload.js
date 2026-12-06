// Unggah file chat ke Vercel Blob (maks 4 MB). Butuh BLOB_READ_WRITE_TOKEN (otomatis saat Blob store dihubungkan).
import { DB_OK, userOf } from './_db.js';

const MAX = 4 * 1024 * 1024;
function kindOf(m) {
  if (m === 'image/gif') return 'gif';
  if (/^image\/(png|jpe?g|webp|avif|bmp)$/.test(m)) return 'image';
  if (/^video\/(mp4|webm|ogg|quicktime)$/.test(m)) return 'video';
  if (/^audio\/(mpeg|mp3|ogg|wav|x-wav|webm|mp4|aac|x-m4a)$/.test(m)) return 'audio';
  return 'file';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!DB_OK) return res.status(500).json({ error: 'Database belum dihubungkan di Vercel.' });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(500).json({ error: 'Penyimpanan file (Vercel Blob) belum dihubungkan.' });
  try {
    const me = await userOf(req);
    if (!me) return res.status(401).json({ error: 'Sesi berakhir. Silakan masuk lagi.', code: 'auth' });
    if ((+req.headers['content-length'] || 0) > MAX) return res.status(413).json({ error: 'Ukuran file maksimal 4 MB.' });
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX) return res.status(413).json({ error: 'Ukuran file maksimal 4 MB.' });
      chunks.push(c);
    }
    if (!size) return res.status(400).json({ error: 'File kosong.' });
    let name = 'file';
    try { name = decodeURIComponent(String(req.headers['x-filename'] || 'file')); } catch { /* pakai default */ }
    name = name.replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file';
    const mime = String(req.headers['x-mime'] || '').toLowerCase().slice(0, 100);
    const kind = kindOf(mime);
    const { put } = await import('@vercel/blob');
    const out = await put('chat/' + me + '/' + name, Buffer.concat(chunks), {
      access: 'public',
      addRandomSuffix: true,
      contentType: kind === 'file' ? 'application/octet-stream' : mime,
    });
    return res.status(200).json({ url: out.url, name, size, kind });
  } catch (e) {
    return res.status(500).json({ error: 'Gagal mengunggah file.' });
  }
}
