<div align="center">
  <br />
  <a href="https://cookstash.kervein.club">
    <img src="../public/favicon.svg" alt="CookStash" width="76" />
  </a>
  <h1>CookStash</h1>
  <p>Self-hosted hardware BOM inventory, board kit readiness, PCB Plaza &amp; federated Stash Market workbench.</p>
  <p>
    <a href="https://cookstash.kervein.club">Live Instance</a>
    ·
    <a href="https://blog.kervein.club/">Blog</a>
    ·
    <a href="https://discord.gg/9sFZJmADVv">Discord</a>
    ·
    <a href="https://tool.kervein.club/">Buy Me a Coffee</a>
  </p>
  <p>
    <a href="https://github.com/Shippuurl/CookStash/stargazers"><img src="https://img.shields.io/github/stars/Shippuurl/CookStash?style=flat&logo=github" alt="GitHub Stars" /></a>
    <a href="../LICENSE"><img src="https://img.shields.io/github/license/Shippuurl/CookStash?style=flat&logo=gnu" alt="License: AGPL-3.0" /></a>
    <a href="https://github.com/Shippuurl/CookStash/commits/main"><img src="https://img.shields.io/github/last-commit/Shippuurl/CookStash?style=flat&logo=git" alt="Last Commit" /></a>
    <a href="https://discord.gg/9sFZJmADVv"><img src="https://img.shields.io/badge/Discord-Join%20Community-5865F2?style=flat&logo=discord&logoColor=white" alt="Discord" /></a>
    <a href="https://tool.kervein.club/"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD04?style=flat&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee" /></a>
  </p>
  <p>
    <a href="../README.md">简体中文</a> · <b>English</b>
  </p>
</div>

<br />

<a href="https://cookstash.kervein.club">
  <img src="./images/overview.png" alt="CookStash Overview" width="100%" />
</a>

## Why CookStash

Prototyping hardware rarely slows down at schematic capture — it slows down hunting through component bins, checking kit readiness, and chasing missing parts. **CookStash** bundles personal BOM inventory, multi-revision boards, a snapshot-isolated PCB Plaza, and read-only multi-ECS federated markets into a single lightweight container, complete with interactive Three.js scenes and a 3D workbench mascot.

- **Single-container self-hosting**: React + Vite + FastAPI + SQLite (WAL) packed into one image — no external database required.
- **Federated Shared Markets**: Connect your CookStash instance with friends' servers via `/.well-known/cookstash-node.json` to browse peer markets and public PCB recipes from one UI.
- **Controlled Invite Codes**: Supports `invite_only` registration with admin-issued invite codes featuring configurable **max uses** (`1–1000` or `0` for unlimited), **expiration days** (`0` for never), and one-click **Revoke Now**.
- **Six-Layer Anti-Abuse Shield**: Built-in HMAC-SHA256 replay protection, honeypot & timing traps, ALTCHA v1 invisible SHA-256 PoW, server-rendered PCB Click verification, 200+ disposable email domain blocklist, optional GeoLite2 policy hooks, plus production Nginx / Caddy + Fail2Ban templates.
- **Native MCP Server**: Includes a zero-dependency stdio MCP server (`backend/mcp_stdio.py`) exposing 14 BOM, board, and procurement tools to MCP-compatible AI clients.

## Features

| Module | What it does |
| --- | --- |
| **Inventory & BOM** | Import LCSC / CSV / Excel BOMs, edit inline in a spreadsheet grid, track price curves, safety stock, and audit logs |
| **Boards & Kit Readiness** | Manage multi-version board BOMs, calculate buildable kits, export shortages, and deduct stock on build |
| **Stash Market & Federation** | Dispatch shortages to the market with one click and connect external CookStash nodes to browse peer markets |
| **PCB Plaza** | Publish original or curated PCB recipes with immutable BOM snapshots and one-click shortage-to-market conversion |
| **Private Vault & Friends** | Strict two-layer profile isolation (public vs. trade card); approved bilateral friends can share surplus stock |
| **Backup & Restore** | Export or restore your personal inventory, boards, and footprints as JSON (merge or replace mode) |

## Quick Start

### Docker Compose (Recommended)

```bash
git clone https://github.com/Shippuurl/CookStash.git
cd CookStash
cp .env.example .env
docker compose up -d --build
```

Open `http://127.0.0.1:8160` in your browser:

1. On first launch with an empty database, complete the initial admin setup wizard.
2. Persistent SQLite data lives in `./backend/data/studio.db` (WAL mode + automatic pre-migration hot backups).
3. Manage registration invites in **Settings → Invite Codes** (set usage limit, expiration, or revoke immediately).

### Production Reverse Proxy & Fail2Ban

Ready-to-use edge hardening templates are included under [`deploy/`](../deploy):

- [`deploy/nginx-cookstash.conf`](../deploy/nginx-cookstash.conf) — Nginx reverse proxy with separate `auth` and `api` rate-limit zones
- [`deploy/Caddyfile`](../deploy/Caddyfile) — Caddy v2 template with automatic HTTPS
- [`deploy/fail2ban/`](../deploy/fail2ban) — Fail2Ban filter and jail for automated abuse IP banning

See [`.env.example`](../.env.example) for all available environment variables.

### Local Development

```bash
# 1. Backend (Python 3.12+)
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8160

# 2. Frontend (Node 22+)
npm install
npm run dev
```

Run the backend security & workflow test suite:

```bash
python -m unittest discover -s backend/tests -v
```

### MCP Integration (Optional)

Configure [`backend/mcp_stdio.py`](../backend/mcp_stdio.py) in any MCP-compatible client:

```json
{
  "mcpServers": {
    "cookstash": {
      "command": "python3",
      "args": ["/path/to/CookStash/backend/mcp_stdio.py"],
      "env": {
        "STUDIO_API_URL": "http://127.0.0.1:8160",
        "STUDIO_USERNAME": "your_username",
        "STUDIO_PASSWORD": "your_password"
      }
    }
  }
}
```

## Tech Stack

- **Frontend**: React 19 · TypeScript · Vite · Tailwind CSS v4 · shadcn/ui · Three.js · i18next (EN / 中文)
- **Backend**: FastAPI · SQLite (WAL) · Pillow 13 (7-step image sanitizer & procedural Click CAPTCHA) · `maxminddb`
- **Deployment**: Multi-stage Docker · Nginx / Caddy · Fail2Ban

## Community & Support

- Questions, ideas, or sharing your self-hosted node: join the [Discord community](https://discord.gg/9sFZJmADVv) or open a [GitHub Issue](https://github.com/Shippuurl/CookStash/issues)
- Author's blog & hardware notes: [blog.kervein.club](https://blog.kervein.club/)
- If CookStash saved you time at the soldering bench, consider starring the repo or buying me a coffee via [tool.kervein.club](https://tool.kervein.club/):

<p align="left">
  <a href="https://tool.kervein.club/">
    <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-tool.kervein.club-FFDD04?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee at tool.kervein.club" />
  </a>
</p>

## License

Released under the [GNU Affero General Public License v3.0 (AGPL-3.0)](../LICENSE).

Copyright © 2026 [Shippuurl](https://github.com/Shippuurl)
