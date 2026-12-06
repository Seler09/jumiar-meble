// JUMIAR Meble – the whole site on Cloudflare (Worker + static assets + R2 for photos).
//  /                     → static files from public/ (index.html, admin.html, img/…)
//  /data/gallery.json    → category list (from R2; falls back to public/ before the first save)
//  /media/…              → photos uploaded via the admin panel (R2)
//  /api/login            → username + password login
//  /api/gallery          → current gallery data (authenticated)
//  /api/save             → save categories and new photos (authenticated)
//
// Secrets (Settings → Variables and Secrets):
//   ADMIN_USER, ADMIN_PASSWORD – admin username and password
//   SESSION_SECRET             – long random string used to sign sessions

const DATA = 'data/gallery.json';
const SESSION_DAYS = 60;
const enc = new TextEncoder();
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    // Canonical host without www.
    if (url.hostname === 'www.jumiar.pl') { url.hostname = 'jumiar.pl'; return Response.redirect(url.toString(), 301); }

    if (path === '/' + DATA && req.method === 'GET') return gallery(req, env);

    if (path.startsWith('/media/') && req.method === 'GET') {
      const key = decodeURIComponent(path.slice(1));
      const obj = await env.MEDIA.get(key);
      if (!obj) return new Response('Not found', { status: 404 });
      return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'ETag': obj.httpEtag } });
    }

    if (path.startsWith('/api/')) {
      // Only accept same-origin requests.
      const origin = req.headers.get('Origin');
      if (req.method !== 'GET' && origin && origin !== url.origin) return json({ error: 'origin' }, 403);
      try { return await api(path, req, env); }
      catch (e) { return json({ error: 'server' }, 500); }
    }

    return env.ASSETS.fetch(req);
  }
};

async function gallery(req, env) {
  const obj = await env.MEDIA.get(DATA);
  if (obj) return new Response(obj.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' } });
  const a = await env.ASSETS.fetch(new Request(new URL('/' + DATA, req.url)));
  return new Response(a.body, { status: a.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' } });
}

async function api(path, req, env) {
  if (path === '/api/login' && req.method === 'POST') {
    const { user, pass } = await req.json();
    const ok = (await safeEqual(String(user || '').trim().toLowerCase(), String(env.ADMIN_USER).toLowerCase()))
             & (await safeEqual(String(pass || ''), String(env.ADMIN_PASSWORD)));
    if (!ok) { await new Promise(r => setTimeout(r, 1500)); return json({ error: 'login' }, 401); }
    return json({ session: await sign(env, Date.now() + SESSION_DAYS * 864e5) });
  }

  if (!(await verify(env, (req.headers.get('Authorization') || '').replace(/^Bearer /, '')))) return json({ error: 'session' }, 401);

  if (path === '/api/gallery' && req.method === 'GET') {
    const r = await gallery(req, env);
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  if (path === '/api/save' && req.method === 'POST') {
    const { categories, hero, market, marketInfo, newPhotos = [] } = await req.json();
    const data = sanitize(categories, hero, market, marketInfo);
    if (!data) return json({ error: 'data' }, 400);
    if (!Array.isArray(newPhotos) || newPhotos.length > 100) return json({ error: 'photo' }, 400);
    for (const n of newPhotos) {
      if (!/^media\/[a-z0-9-]{1,80}\.jpg$/.test(n?.path) || typeof n.base64 !== 'string' || n.base64.length > 8e6) return json({ error: 'photo' }, 400);
      const bytes = Uint8Array.from(atob(n.base64), c => c.charCodeAt(0));
      await env.MEDIA.put(n.path, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    }
    await env.MEDIA.put(DATA, JSON.stringify(data, null, 2) + '\n', { httpMetadata: { contentType: 'application/json' } });

    // Cleanup: delete media that is no longer referenced by any category.
    const used = new Set([data.hero, data.market, ...data.categories.flatMap(k => [...k.photos, k.cover])].map(p => p.replace(/^\/+/, '')));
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

// Accept only the expected shape: hero and market photos plus categories with name, description, cover and photos (img/ or media/).
function sanitize(list, hero, market, info) {
  if (!Array.isArray(list) || list.length > 50) return null;
  const okImg = p => typeof p === 'string' && /^\/?(img|media)\/[A-Za-z0-9._-]{1,120}$/.test(p);
  const out = [];
  for (const c of list) {
    const name = String(c?.name || '').trim().slice(0, 60);
    if (!name || !Array.isArray(c.photos) || c.photos.length > 300 || !c.photos.every(okImg)) return null;
    out.push({ name, description: String(c.description || '').trim().slice(0, 160), cover: c.cover && okImg(c.cover) ? c.cover : '', photos: c.photos });
  }
  const txt = (v, n) => String(v ?? '').trim().slice(0, n);
  const marketInfo = { show: info?.show !== false, eyebrow: txt(info?.eyebrow, 40), title: txt(info?.title, 80), text: txt(info?.text, 400) };
  return { hero: okImg(hero) ? hero : '', market: okImg(market) ? market : '', marketInfo, categories: out };
}

async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
}
async function sign(env, exp) { return `${exp}.${await hmac(env, 'jumiar:' + exp)}` }
async function verify(env, t) {
  const [exp, sig] = String(t).split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(env, 'jumiar:' + exp));
}
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y); let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 ? 1 : 0;
}
