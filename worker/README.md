# JUMIAR – hosting na Cloudflare

Cała strona działa jako jeden Cloudflare Worker:
- `public/` – pliki strony (strona główna, panel `admin`, zdjęcia startowe),
- R2 `jumiar-media` – zdjęcia wgrane przez Artura i aktualna lista kategorii,
- `worker/index.js` – logowanie i zapisywanie zmian z panelu.

## Sekrety (Workers → jumiar → Settings → Variables and Secrets)
- `ADMIN_USER` – login Artura
- `ADMIN_PASSWORD` – hasło Artura
- `SESSION_SECRET` – długi losowy ciąg (zmiana wyloguje wszystkie urządzenia)

## Zmiana hasła
Zmień `ADMIN_PASSWORD`.
