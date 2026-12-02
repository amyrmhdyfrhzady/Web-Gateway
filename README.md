# Web Gateway

Static GitHub Pages frontend with a Cloudflare Workers reverse-proxy backend.

## Runtime resources

- Frontend: GitHub Pages via `.github/workflows/pages.yml`
- Backend: Cloudflare Worker `web-gateway`
- Storage: Cloudflare D1 database `web-gateway`, binding `DB`
- D1 schema: `worker/migrations/0001_init.sql`

D1 stores short-lived origin-bound sessions and privacy-preserving rate-limit counters. Client IP addresses are SHA-256 hashed before storage. No KV binding is used by Engine V2.

The frontend currently targets `https://web-gateway.agkirusu4su5s.workers.dev`.

## Development

- Branch: `engine-v2`
- Run tests: `npm test`
- Syntax checks: `npm run check`
- D1 migration: `npx wrangler d1 migrations apply web-gateway --remote`

Do not deploy this branch to the production Worker until the security and compatibility release gates pass.

## Security status

The gateway is still experimental. URL hostname policy and anonymous rate limiting are implemented, but hostname validation alone does not stop DNS rebinding. Production use requires verified destination-IP enforcement, request/response size budgets, concurrency limits, and external security testing.

Do not expose this service as an unrestricted public proxy until the SSRF/DNS-rebinding gate is closed.

## Compatibility limits

The HTML compatibility bootstrap rewrites same-origin Fetch/XHR, History API, and window.open URLs. Cross-origin dynamic API calls are not yet fully bridged. This is not a universal browser proxy: WebSockets, service workers, WebAuthn, DRM, strict origin-bound authentication, and complex client-side security assumptions may not work.

## Local frontend

Open `index.html` in a browser. The form calls the Worker API.
