# peepsmap
Self-hosted family locator powered by Home Assistant.

- Image: `ghcr.io/clejason/peepsmap:latest`
- Port: `8080` (container)
- Health: `GET /healthz`
- Icon: `/icon.png` (256x256 PNG) and `/icon.svg` (SVG)

## Environment variables
- `HA_URL`: Home Assistant base URL (e.g. `http://192.168.1.50:8123` or `https://YOUR_HA_URL`)
- `HA_TOKEN`: Home Assistant Long-Lived Access Token
- `PEEPS_USERS`: Family logins without HA accounts, e.g. `alex:1234,sam:5678` (optional; if unset, no login prompt is shown)
- `DATA_DIR`: Persistent trip & session storage path (default `/app/data` in container)
- `HA_POLL_MS`: Poll interval in ms (default `10000`)
- `HA_ENTITIES`: Optional comma-separated `person.*` entity IDs to include

## Run from git
```bash
git clone https://github.com/CleJason/peepsmap.git
cd peepsmap
cp .env.example .env
docker compose up -d --build
```

To update later:
```bash
git pull && docker compose up -d --build
```
