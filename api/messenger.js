// Backend Messenger — Vercel Function + Upstash Redis (REST). Tanpa dependensi npm.
import crypto from 'node:crypto';

import { DB_OK, pipe, q, tokenOf } from './_db.js';

const okUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.endsWith('.public.blob.vercel-storage.com'); } catch { return false; } };
const KINDS = ['image', 'gif', 'video', 'audio', 'file'];
const norm = (u) => String(u || '').trim().toLowerCase();
const pair = (a, b) => [a, b].sort().join('|');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

async function newSession(u) {
  const token = crypto.randomBytes(24).toString('hex');
  await q('SET', 'session:' + token, u, 'EX', 2592000);
  return { token, username: u };
}

async function route(b, req) {
  const a = b.action;

  if (a === 'register') {
    const u = norm(b.username), p = String(b.password || '');
    if (!/^[a-z0-9_]{3,20}$/.test(u)) return [400, { error: 'Username 3–20 karakter: huruf, angka, atau _.' }];
    if (p.length < 6 || p.length > 72) return [400, { error: 'Password minimal 6 karakter.' }];
    const salt = crypto.randomBytes(16).toString('hex');
    const ok = await q('SET', 'user:' + u, JSON.stringify({ salt, hash: hashPw(p, salt) }), 'NX');
    if (!ok) return [409, { error: 'Username sudah dipakai.' }];
    await q('SADD', 'users', u);
    return [200, await newSession(u)];
  }

  if (a === 'login') {
    const u = norm(b.username), p = String(b.password || '');
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const key = 'rl:' + ip + ':' + u;
    const n = await q('INCR', key);
    if (n === 1) await q('EXPIRE', key, 600);
    if (n > 8) return [429, { error: 'Terlalu banyak percobaan. Coba lagi 10 menit lagi.' }];
    const rec = parse(await q('GET', 'user:' + u));
    if (!rec) return [404, { error: 'Tidak ada akun ini.', code: 'no_account' }];
    const good = crypto.timingSafeEqual(Buffer.from(hashPw(p, rec.salt), 'hex'), Buffer.from(rec.hash, 'hex'));
    if (!good) return [401, { error: 'Username atau password yang kamu tulis salah.', code: 'bad_password' }];
    await q('DEL', key);
    return [200, await newSession(u)];
  }

  const tok = tokenOf(req);
  const me = tok ? await q('GET', 'session:' + tok) : null;
  if (!me) return [401, { error: 'Sesi berakhir. Silakan masuk lagi.', code: 'auth' }];

  if (a === 'logout') { await q('DEL', 'session:' + tok); return [200, { ok: true }]; }

  if (a === 'bootstrap') {
    const [users, peers, flat] = await pipe([['SMEMBERS', 'users'], ['SMEMBERS', 'convs:' + me], ['HGETALL', 'unread:' + me]]);
    const unread = {};
    for (let i = 0; i < flat.length; i += 2) unread[flat[i]] = +flat[i + 1];
    const cmds = peers.flatMap((p) => [['GET', 'rel:' + pair(me, p)], ['LRANGE', 'conv:' + pair(me, p), -1, -1]]);
    const res = cmds.length ? await pipe(cmds) : [];
    const chats = peers.map((p, i) => {
      const rel = parse(res[i * 2]) || {};
      return { peer: p, status: rel.status, from: rel.from, last: parse((res[i * 2 + 1] || [])[0]), unread: unread[p] || 0 };
    }).sort((x, y) => ((y.last && y.last.t) || 0) - ((x.last && x.last.t) || 0));
    return [200, { me, users: users.filter((x) => x !== me).sort(), chats }];
  }

  if (a === 'history') {
    const p = norm(b.peer).slice(0, 20), k = pair(me, p);
    const [rel, msgs, ty] = await pipe([['GET', 'rel:' + k], ['LRANGE', 'conv:' + k, -100, -1], ['EXISTS', 'typing:' + k + ':' + p]]);
    const list = msgs.map(parse).filter(Boolean);
    if ((list.length ? list[list.length - 1].id : '') !== String(b.last || '')) await q('HDEL', 'unread:' + me, p);
    return [200, { rel: parse(rel), msgs: list, typing: !!ty }];
  }

  if (a === 'typing') {
    const to = norm(b.to).slice(0, 20);
    if (to && to !== me) await q('SET', 'typing:' + pair(me, to) + ':' + me, '1', 'EX', 4);
    return [200, { ok: true }];
  }

  if (a === 'send') {
    const to = norm(b.to), text = String(b.text || '').trim().slice(0, 1000), kind = String(b.kind || 'text');
    let extra = {};
    if (kind === 'text') { if (!text) return [400, { error: 'Pesan kosong.' }]; }
    else if (kind === 'sticker') {
      if (!/^[a-z0-9-]{1,24}$/.test(String(b.sid || ''))) return [400, { error: 'Stiker tidak valid.' }];
      extra = { kind, sid: b.sid };
    } else if (KINDS.includes(kind)) {
      if (!okUrl(String(b.url || ''))) return [400, { error: 'File tidak valid.' }];
      extra = { kind, url: String(b.url), name: String(b.name || 'file').slice(0, 80), size: Math.max(0, +b.size || 0) };
    } else return [400, { error: 'Jenis pesan tidak dikenal.' }];
    if (to === me) return [400, { error: 'Tidak bisa mengirim ke diri sendiri.' }];
    if (!(await q('SISMEMBER', 'users', to))) return [404, { error: 'Akun tujuan tidak ada.' }];
    const k = pair(me, to);
    let rel = parse(await q('GET', 'rel:' + k));
    if (!rel) rel = { status: 'pending', from: me, count: 0 };
    else if (rel.status === 'declined') {
      if (rel.from === me) return [403, { error: 'Permintaan pesanmu ditolak.' }];
      rel = { status: 'accepted', from: rel.from };
    }
    if (rel.status === 'pending') {
      if (rel.from !== me) rel.status = 'accepted';
      else if (rel.count >= 3) return [403, { error: 'Menunggu ' + to + ' menerima pesanmu.' }];
      else rel.count++;
    }
    const msg = { id: crypto.randomBytes(6).toString('hex'), from: me, t: Date.now(), ...(extra.kind ? extra : { kind: 'text', text }) };
    await pipe([
      ['SET', 'rel:' + k, JSON.stringify(rel)],
      ['RPUSH', 'conv:' + k, JSON.stringify(msg)], ['LTRIM', 'conv:' + k, -500, -1],
      ['SADD', 'convs:' + me, to], ['SADD', 'convs:' + to, me],
      ['HINCRBY', 'unread:' + to, me, 1],
    ]);
    return [200, { msg, rel }];
  }

  if (a === 'respond') {
    const p = norm(b.peer), k = pair(me, p);
    const rel = parse(await q('GET', 'rel:' + k));
    if (!rel || rel.status !== 'pending' || rel.from !== p) return [400, { error: 'Tidak ada permintaan pesan.' }];
    if (b.accept) {
      rel.status = 'accepted';
      await q('SET', 'rel:' + k, JSON.stringify(rel));
    } else {
      rel.status = 'declined';
      await pipe([['SET', 'rel:' + k, JSON.stringify(rel)], ['DEL', 'conv:' + k], ['SREM', 'convs:' + me, p], ['HDEL', 'unread:' + me, p]]);
    }
    return [200, { rel }];
  }

  return [400, { error: 'Aksi tidak dikenal.' }];
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!DB_OK) return res.status(500).json({ error: 'Database belum dihubungkan di Vercel (Upstash Redis).' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const [status, body] = await route(b, req);
    return res.status(status).json(body);
  } catch (e) {
    return res.status(500).json({ error: 'Terjadi kesalahan server.' });
  }
}
