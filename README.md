# split-manager

Web manager for server-side sing-box split routing.

This project runs a small Node.js HTTP service with a static UI. It reads and edits a sing-box JSON config, shows recent connections, manages domain routing rules, exposes lightweight VPS status, and provides a short LLM-readable context endpoint.

Public endpoints used by the live deployment:

- UI: <https://fenliu.sysmeng.com/>
- LLM Markdown: <https://fenliu-api.sysmeng.com/>
- LLM JSON: <https://fenliu-api.sysmeng.com/json>

## Features

- Manage sing-box route rules from a browser.
- Assign connection domains to an outbound line.
- Show recent connection timing and speed data.
- Read Clash API connection state when available.
- Show VPS runtime status.
- Integrate with `baoweise-bot/aimili-vpngate` through a sanitized summary API.
- Keep write APIs behind an admin token.

## Requirements

- Node.js 18 or newer
- sing-box installed on the target server
- A writable sing-box config path
- Optional Clash API endpoint for live connection data
- Optional aimili-vpngate installation for VPNGate native-IP status

## Quick Start

```powershell
npm install
copy .env.example .env
npm start
```

The service defaults to `127.0.0.1:3060`. For production, run it behind nginx or Cloudflare Tunnel and provide a real `ADMIN_TOKEN`.

## Configuration

All runtime configuration is read from environment variables.

See [.env.example](.env.example) for the supported variables.

Do not commit real tokens, sing-box configs, Cloudflare credentials, node passwords, subscription files, or VPNGate runtime state to this repository.

## Documentation

- [PROJECT.md](PROJECT.md): detailed deployment and API notes
- [LLM_CONTEXT.md](LLM_CONTEXT.md): short context document for another LLM

## License

MIT
