// Serwer panelu JUMIAR (Cloudflare Worker).
// Sprawdza login i hasło Artura, a zmiany w galerii zapisuje w repozytorium GitHub.
// Klucz GitHuba i hasło są w sekretach Workera – nigdy nie trafiają do przeglądarki.
//
// Sekrety / zmienne (Settings → Variables and Secrets):
//   GITHUB_TOKEN    – klucz fine-grained, tylko repo jumiar-meble, Contents: Read and write   (Secret)
//   ADMIN_USER      – login Artura, np. "artur"                                               (Secret)
//   ADMIN_PASSWORD  – hasło Artura                                                            (Secret)
//   SESSION_SECRET  – długi losowy ciąg znaków do podpisywania sesji                          (Secret)
//   ALLOWED_ORIGINS – "https://jumiar.pl,https://www.jumiar.pl"                               (Text)

const OWNER = 'Seler09', REPO = 'jumiar-meble', BRANCH = 'main', DATA = 'dane/galeria.json';
const SESSION_DAYS = 60;
const enc = new TextEncoder();

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' }
      : {};
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!cors['Access-Control-Allow-Origin']) return json({ error: 'origin' }, 403);

    const path = new URL(req.url).pathname;
    try {
      if (path === '/login' && req.method === 'POST') {
        const { user, pass } = await req.json();
        const ok = (await same(String(user || '').trim().toLowerCase(), String(env.ADMIN_USER).toLowerCase()))
                 & (await same(String(pass || ''), String(env.ADMIN_PASSWORD)));
        if (!ok) { await new Promise(r => setTimeout(r, 1500)); return json({ error: 'login' }, 401); }
        return json({ session: await sign(env, Date.now() + SESSION_DAYS * 864e5) });
      }

      if (!(await verify(env, (req.headers.get('Authorization') || '').replace(/^Bearer /, '')))) return json({ error: 'session' }, 401);
      const gh = (p, opt = {}) => fetch(`https://api.github.com/repos/${OWNER}/${REPO}${p}`, {
        ...opt, headers: { 'Authorization': 'Bearer ' + env.GITHUB_TOKEN, 'Accept': 'application/vnd.github+json', 'User-Agent': 'jumiar-panel', ...(opt.body ? { 'Content-Type': 'application/json' } : {}) }
      }).then(async r => { if (!r.ok) { const e = new Error('github ' + r.status); e.status = r.status; throw e } return r.json() });

      if (path === '/galeria' && req.method === 'GET') {
        const f = await gh(`/contents/${DATA}?ref=${BRANCH}`);
        const bytes = Uint8Array.from(atob(f.content.replace(/\n/g, '')), c => c.charCodeAt(0));
        return json(JSON.parse(new TextDecoder().decode(bytes)));
      }

      if (path === '/zapisz' && req.method === 'POST') {
        const { kategorie, nowe = [] } = await req.json();
        const data = clean(kategorie);
        if (!data) return json({ error: 'dane' }, 400);
        const tree = [];
        for (const n of nowe) {
          if (!/^img\/[a-z0-9-]{1,80}\.jpg$/.test(n.path) || typeof n.base64 !== 'string' || n.base64.length > 8e6) return json({ error: 'zdjecie' }, 400);
          const b = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: n.base64, encoding: 'base64' }) });
          tree.push({ path: n.path, mode: '100644', type: 'blob', sha: b.sha });
        }
        tree.push({ path: DATA, mode: '100644', type: 'blob', content: JSON.stringify(data, null, 2) + '\n' });
        const head = (await gh(`/git/ref/heads/${BRANCH}`)).object.sha;
        const base = (await gh(`/git/commits/${head}`)).tree.sha;
        const t = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: base, tree }) });
        const c = await gh('/git/commits', { method: 'POST', body: JSON.stringify({ message: 'Panel: aktualizacja galerii', tree: t.sha, parents: [head] }) });
        await gh(`/git/refs/heads/${BRANCH}`, { method: 'PATCH', body: JSON.stringify({ sha: c.sha }) });
        return json({ ok: true });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'server', status: e.status || 0 }, e.status === 409 || e.status === 422 ? 409 : 502);
    }
  }
};

// Tylko dozwolona struktura: kategorie z nazwą, opisem, okładką i listą zdjęć z folderu img/.
function clean(k) {
  if (!Array.isArray(k) || k.length > 50) return null;
  const okImg = p => typeof p === 'string' && /^\/?img\/[A-Za-z0-9._-]{1,120}$/.test(p);
  const out = [];
  for (const c of k) {
    const nazwa = String(c?.nazwa || '').trim().slice(0, 60);
    if (!nazwa || !Array.isArray(c.zdjecia) || c.zdjecia.length > 300 || !c.zdjecia.every(okImg)) return null;
    const okladka = c.okladka && okImg(c.okladka) ? c.okladka : '';
    out.push({ nazwa, opis: String(c.opis || '').trim().slice(0, 160), okladka, zdjecia: c.zdjecia });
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
// Porównanie odporne na pomiar czasu.
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y); let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 ? 1 : 0;
}
