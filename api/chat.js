// Vercel Serverless Function — menyimpan kunci Gemini di sisi server.
// Atur di Vercel: Settings > Environment Variables > GEMINI_API_KEY
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
const SYSTEM = 'Anda asisten AI berbahasa Indonesia di launcher. Jawab dengan ramah, jelas, dan ringkas.';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Vercel.' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const contents = Array.isArray(body.contents) ? body.contents.slice(-9) : [];
  if (!contents.length) return res.status(400).json({ error: 'Pesan kosong.' });

  let lastError = 'Gagal menghubungi Gemini.';
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents }),
          }
        );
        const j = await r.json().catch(() => ({}));
        if (r.ok) {
          const text = j?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('');
          if (text) return res.status(200).json({ text });
          lastError = 'Respons kosong dari AI.';
          break;
        }
        lastError = j?.error?.message || `HTTP ${r.status}`;
        if (r.status === 429 || r.status >= 500) { await new Promise((z) => setTimeout(z, 800)); continue; }
        break;
      } catch (e) {
        lastError = e.message || lastError;
      }
    }
  }
  return res.status(502).json({ error: lastError });
}
