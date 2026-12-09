# peepsmap
Self-hosted family locator powered by Home Assistant.

- Image: `ghcr.io/clejason/peepsmap:latest`
- Port: `8080` (container)
- Health: `GET /healthz`
- Icon: `/icon.png` (256x256 PNG) and `/icon.svg` (SVG)

## Run from git
```bash
git clone https://github.com/CleJason/peepsmap.git
cd peepsmap
docker compose up -d --build
```

To update later:
```bash
git pull && docker compose up -d --build
```
