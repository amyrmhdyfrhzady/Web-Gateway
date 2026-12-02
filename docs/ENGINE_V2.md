# Web Gateway Engine V2

## Product contract

- Anonymous access: no account, login, API key, or user registration.
- Arbitrary public HTTP(S) destinations are supported; non-public, local, link-local, reserved, and metadata destinations are denied.
- Anonymous does not mean unmetered: per-IP and global abuse controls, request budgets, concurrency limits, and emergency kill switches are mandatory.
- No claim of universal website compatibility. Compatibility is measured against a repeatable test corpus.

## Runtime architecture

1. **Edge ingress** — canonical URL parsing, method policy, header normalization, request-size checks, request IDs, security headers, and structured errors.
2. **Abuse control** — D1 transactional batches maintain per-IP and global rate-limit buckets. IP addresses are SHA-256 hashed before storage. D1 is selected for persistent session metadata and atomic counter updates; no KV binding is used.
3. **Session service** — cryptographically random, short-lived, origin-bound sessions stored in D1. Session records contain only origin and creation/expiry timestamps.
4. **Destination policy** — HTTP/HTTPS only; reject credentials, IP literals, non-standard ports, malformed/ambiguous hostnames, localhost/private/reserved suffixes, and metadata names. Revalidate every redirect and every asset destination.
5. **Transport** — streaming request/response bodies; manual redirect handling; strict hop-by-hop header removal; safe request-header allowlist; bounded retries only for idempotent methods; upstream timeout/error mapping.
6. **Representation adapters** — HTML URL/form/srcset rewriting, CSS URL rewriting, redirect rewriting, cookie isolation, and opt-in compatibility transforms. Binary content remains streamed and unbuffered.
7. **Observability** — request IDs, bounded structured logs, aggregate metrics, no full URLs/query strings/cookies/authorization values in logs.
8. **Frontend** — responsive interface, clear status/errors, keyboard and screen-reader support, no third-party analytics by default.

## Public anonymous service safeguards

- No user accounts or API keys.
- Rate limits are enforced using D1 batched upserts for per-IP and global counters. Keep budgets conservative because every request that consumes a bucket creates D1 writes.
- Global and per-client budgets; concurrency ceilings; request and header size limits; bounded redirect depth; bounded HTML/CSS transformation size; streamed binary responses.
- Challenge escalation (Turnstile) can be enabled when abuse thresholds are crossed without requiring registration.
- Operator kill switch and destination denylist.
- Publish an acceptable-use and privacy notice before public launch.

## Critical security gate: DNS rebinding / SSRF

Hostname string checks alone are insufficient. This Worker currently runs on `workers.dev` with no origin server or origin binding. Cloudflare documents that global `fetch()` from Workers without an origin server is restricted to the public Internet, while Workers that proxy their own zone origin have a legacy SSRF caveat. This is a platform-level egress control, not an application DNS-pinning API. The release gate therefore requires staging verification against private IPv4/IPv6, metadata endpoints, public hostnames resolving to private addresses, and DNS rebinding across repeated requests. Every redirect and external asset must still be revalidated by application policy. If the deployed topology later adds an origin server or origin binding, reassess this guarantee before release. See [Cloudflare's Workers security explanation](https://blog.cloudflare.com/workers-environment-live-object-bindings/#ssrf-is-not-a-thing).

## Compatibility boundaries

A URL-rewriting reverse proxy cannot guarantee parity with a normal browser origin. Origin-bound authentication, WebSockets, service workers, WebAuthn, DRM, strict CSP/CORS assumptions, streaming media, and complex client-side applications need explicit compatibility work and tests. Do not strip security policies indiscriminately just to make a site render.

## Cloudflare plan constraints

Workers Free currently documents 100,000 requests/day, 10 ms CPU/request, 50 external subrequests/request, 128 MB memory, and six simultaneous outgoing connections/request. These limits make an unmetered public service unsuitable for a free-tier launch. Configure spending controls and conservative service budgets before public exposure.

## Release gates

- Unit tests for URL parsing, header policy, cookie isolation, redirect handling, HTML/CSS rewriting, and error mapping.
- Security tests for private IPv4/IPv6, IPv4-mapped IPv6, alternate numeric IP encodings, credentials, DNS rebinding, metadata endpoints, redirect chains, and cross-session access.
- Integration tests for GET/HEAD/POST, compressed and binary bodies, range requests, cookies, forms, redirects, CSS assets, and cancellation/streaming.
- Load tests for burst traffic, hot IPs, global overload, and graceful 429/503 behavior.
- Staging deployment and external smoke tests before production deployment.

## Deployment policy

V2 is developed on the `engine-v2` branch. The current production branch and Worker remain unchanged until release gates pass. No automatic production deployment from this branch.
