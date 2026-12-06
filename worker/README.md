# Serwer panelu (Cloudflare Worker)

Panel `jumiar.pl/admin` loguje Artura loginem i hasłem przez ten mały serwer.
Serwer trzyma w ukryciu klucz GitHuba i to on zapisuje zmiany w repozytorium.
Domena zostaje w OVH – serwer działa pod darmowym adresem `*.workers.dev`.

## Uruchomienie (jednorazowo)

1. Załóż darmowe konto na https://dash.cloudflare.com
2. **Workers & Pages → Create → Create Worker** → nazwa: `jumiar-panel` → Deploy.
3. **Edit code** → usuń przykładowy kod → wklej całą zawartość `panel-worker.js` → **Deploy**.
4. **Settings → Variables and Secrets → Add**:
   - `GITHUB_TOKEN` (Secret) – klucz fine-grained: tylko repo `jumiar-meble`, uprawnienie *Contents: Read and write*
   - `ADMIN_USER` (Secret) – login Artura, np. `artur`
   - `ADMIN_PASSWORD` (Secret) – hasło Artura
   - `SESSION_SECRET` (Secret) – długi losowy ciąg (np. 40 przypadkowych znaków)
   - `ALLOWED_ORIGINS` (Text) – `https://jumiar.pl,https://www.jumiar.pl`
5. Skopiuj adres Workera (np. `https://jumiar-panel.twoja-nazwa.workers.dev`) i wpisz go w `admin.html` w linii `const WORKER=...`.

## Zmiana hasła
Zmień `ADMIN_PASSWORD` w ustawieniach Workera.

## Wylogowanie wszystkich urządzeń
Zmień `SESSION_SECRET` – wszystkie zapamiętane logowania przestaną działać.
