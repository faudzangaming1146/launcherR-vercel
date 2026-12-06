// Helper bersama (awalan "_" = bukan route).
export const DB_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
export const DB_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const DB_OK = !!(DB_URL && DB_TOKEN);

export async function pipe(cmds) {
  const r = await fetch(DB_URL + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + DB_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j)) throw new Error('db');
  return j.map((x) => { if (x.error) throw new Error(x.error); return x.result; });
}
export const q = async (...c) => (await pipe([c]))[0];

export const tokenOf = (req) => {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  return /^[a-f0-9]{48}$/.test(t) ? t : '';
};
export async function userOf(req) {
  const t = tokenOf(req);
  return t ? await q('GET', 'session:' + t) : null;
}
