// JUMIAR Meble – cała strona na Cloudflare (Worker + pliki strony + R2 na zdjęcia).
//  /                     → pliki strony z folderu public/ (index.html, admin.html, img/…)
//  /dane/galeria.json    → lista kategorii (z R2; przy pierwszym uruchomieniu z public/)
//  /media/…              → zdjęcia wgrane przez Artura (R2)
//  /api/login            → logowanie loginem i hasłem
//  /api/zapisz           → zapis kategorii i nowych zdjęć (tylko po zalogowaniu)
//
// Sekrety (Settings → Variables and Secrets):
//   ADMIN_USER, ADMIN_PASSWORD – login i hasło Artura
//   SESSION_SECRET             – długi losowy ciąg do podpisywania logowań

const DATA = 'dane/galeria.json';
const SESSION_DAYS = 60;
const enc = new TextEncoder();
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    // Kanoniczny adres bez www.
    if (url.hostname === 'www.jumiar.pl') { url.hostname = 'jumiar.pl'; return Response.redirect(url.toString(), 301); }

    if (path === '/' + DATA && req.method === 'GET') return galeria(req, env);

    if (path.startsWith('/media/') && req.method === 'GET') {
      const key = decodeURIComponent(path.slice(1));
      const obj = await env.MEDIA.get(key);
      if (!obj) return new Response('Nie znaleziono', { status: 404 });
      return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'ETag': obj.httpEtag } });
    }

    if (path.startsWith('/api/')) {
      // Tylko zapytania z tej samej strony.
      const origin = req.headers.get('Origin');
      if (req.method !== 'GET' && origin && origin !== url.origin) return json({ error: 'origin' }, 403);
      try { return await api(path, req, env); }
      catch (e) { return json({ error: 'server' }, 500); }
    }

    return env.ASSETS.fetch(req);
  }
};

async function galeria(req, env) {
  const obj = await env.MEDIA.get(DATA);
  if (obj) return new Response(obj.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' } });
  const a = await env.ASSETS.fetch(new Request(new URL('/' + DATA, req.url)));
  return new Response(a.body, { status: a.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' } });
}

async function api(path, req, env) {
  if (path === '/api/login' && req.method === 'POST') {
    const { user, pass } = await req.json();
    const ok = (await same(String(user || '').trim().toLowerCase(), String(env.ADMIN_USER).toLowerCase()))
             & (await same(String(pass || ''), String(env.ADMIN_PASSWORD)));
    if (!ok) { await new Promise(r => setTimeout(r, 1500)); return json({ error: 'login' }, 401); }
    return json({ session: await sign(env, Date.now() + SESSION_DAYS * 864e5) });
  }

  if (!(await verify(env, (req.headers.get('Authorization') || '').replace(/^Bearer /, '')))) return json({ error: 'session' }, 401);

  if (path === '/api/galeria' && req.method === 'GET') {
    const r = await galeria(req, env);
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  if (path === '/api/zapisz' && req.method === 'POST') {
    const { kategorie, nowe = [] } = await req.json();
    const data = clean(kategorie);
    if (!data) return json({ error: 'dane' }, 400);
    if (!Array.isArray(nowe) || nowe.length > 100) return json({ error: 'zdjecie' }, 400);
    for (const n of nowe) {
      if (!/^media\/[a-z0-9-]{1,80}\.jpg$/.test(n?.path) || typeof n.base64 !== 'string' || n.base64.length > 8e6) return json({ error: 'zdjecie' }, 400);
      const bytes = Uint8Array.from(atob(n.base64), c => c.charCodeAt(0));
      await env.MEDIA.put(n.path, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    }
    await env.MEDIA.put(DATA, JSON.stringify(data, null, 2) + '\n', { httpMetadata: { contentType: 'application/json' } });

    // Sprzątanie: usuń z R2 zdjęcia, których nie ma już w żadnej kategorii.
    const used = new Set(data.kategorie.flatMap(k => [...k.zdjecia, k.okladka]).map(p => p.replace(/^\/+/, '')));
    let cursor;
    do {
      const list = await env.MEDIA.list({ prefix: 'media/', cursor });
      const old = list.objects.map(o => o.key).filter(k => !used.has(k));
      if (old.length) await env.MEDIA.delete(old);
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
    return json({ ok: true });
  }

  return json({ error: 'not found' }, 404);
}

// Tylko dozwolona struktura: kategorie z nazwą, opisem, okładką i zdjęciami z img/ lub media/.
function clean(k) {
  if (!Array.isArray(k) || k.length > 50) return null;
  const okImg = p => typeof p === 'string' && /^\/?(img|media)\/[A-Za-z0-9._-]{1,120}$/.test(p);
  const out = [];
  for (const c of k) {
    const nazwa = String(c?.nazwa || '').trim().slice(0, 60);
    if (!nazwa || !Array.isArray(c.zdjecia) || c.zdjecia.length > 300 || !c.zdjecia.every(okImg)) return null;
    out.push({ nazwa, opis: String(c.opis || '').trim().slice(0, 160), okladka: c.okladka && okImg(c.okladka) ? c.okladka : '', zdjecia: c.zdjecia });
  }
  return { kategorie: out };
}

async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
}
async function sign(env, exp) { return `${exp}.${await hmac(env, 'jumiar:' + exp)}` }
async function verify(env, t) {
  const [exp, sig] = String(t).split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return same(sig, await hmac(env, 'jumiar:' + exp));
}
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y); let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 ? 1 : 0;
}
