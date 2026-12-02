# Web Gateway

Static GitHub Pages frontend with a Cloudflare Workers reverse-proxy backend.

## Deployment

- Frontend: GitHub Pages via `.github/workflows/pages.yml`
- Backend: Cloudflare Worker `web-gateway`
- Session storage: Cloudflare KV namespace `web-gateway-sessions`

The frontend targets `https://web-gateway.agkirusu4su5s.workers.dev`.

## Important limitations

This is an experimental compatibility layer, not a universal browser proxy. Websites using complex client-side routing, strict origin-bound authentication, WebSockets, service workers, DRM, or unusual security policies may not work.

Do not expose this service as an unrestricted public proxy. Before broad public use, add and independently test robust destination-IP enforcement against DNS rebinding, per-user abuse controls, request/response size limits, and stricter session isolation. Hostname checks alone are not a complete SSRF defense.

## Local frontend

Open `index.html` in a browser. The form calls the deployed Worker API.