# JUMIAR – Cloudflare hosting

The whole site runs as a single Cloudflare Worker:
- `public/` – static files (home page, `admin` panel, initial photos, `data/gallery.json` seed),
- R2 bucket `jumiar-media` – photos uploaded from the admin panel and the live `data/gallery.json`,
- `worker/index.js` – login and saving changes from the panel.

## Secrets (Workers → jumiar → Settings → Variables and Secrets)
- `ADMIN_USER` – admin username
- `ADMIN_PASSWORD` – admin password
- `SESSION_SECRET` – long random string (changing it logs out every device)

## Changing the password
Update `ADMIN_PASSWORD`.
