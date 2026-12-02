import { parsePublicHttpUrl } from "./v2/url-policy.js";
import { createUpstreamRequest, createDownstreamHeaders, validateProxyMethod, isRedirectStatus, resolveRedirect, mapUpstreamFailure, readRequestTextLimited } from "./v2/transport.js";
import { createSession, getSession, enforceAnonymousLimits } from "./v2/storage.js";
import { buildCompatibilityScript } from "./v2/compat.js";

const SESSION_TTL = 3600;
const MAX_URL_LENGTH = 4096;
const MAX_CSS_BYTES = 1048576;
const UPSTREAM_TIMEOUT_MS = 20000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type"
  } });
}

function corsPreflight() {
  return new Response(null, { status: 204, headers: {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    "cache-control": "no-store"
  } });
}

function validateTarget(input, base) {
  return parsePublicHttpUrl(input, base);
}

function proxyPath(id, target) { return "/s/" + id + target.pathname + target.search + target.hash; }
function assetPath(id, target) { return "/asset/" + id + "?url=" + encodeURIComponent(target.href); }

function rewriteCookies(headers, id) {
  const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : (headers.get("set-cookie") ? [headers.get("set-cookie")] : []);
  headers.delete("set-cookie");
  for (let cookie of cookies) {
    cookie = cookie.replace(/;\s*domain=[^;]*/ig, "");
    if (!/;\s*path=/i.test(cookie)) cookie += "; Path=/s/" + id + "/";
    else cookie = cookie.replace(/;\s*path=([^;]*)/i, (_, path) => "; Path=" + (path === "/" ? "/s/" + id + "/" : "/s/" + id + (path.startsWith("/") ? path : "/" + path)));
    headers.append("set-cookie", cookie);
  }
}

async function fetchTarget(target, request, id, env, mode) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]);
  const upstreamRequest = createUpstreamRequest(request, target.href, {
    includeCookies: mode === "page",
    origin: target.origin,
    referer: target.href,
    signal
  });
  let upstream;
  try {
    upstream = await fetch(upstreamRequest);
  } catch (error) {
    const failure = mapUpstreamFailure(error);
    return new Response(failure.code === "UPSTREAM_TIMEOUT" ? "Upstream request timed out." : "Upstream is unavailable.", {
      status: failure.status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
  }
  if (isRedirectStatus(upstream.status)) {
    const location = upstream.headers.get("location");
    if (location) {
      const next = validateTarget(resolveRedirect(location, target.href).href);
      const nextId = next.origin === target.origin ? id : await createSession(env.DB, next.origin, SESSION_TTL);
      return Response.redirect(new URL(proxyPath(nextId, next), new URL(request.url).origin).href, upstream.status);
    }
  }
  const out = createDownstreamHeaders(upstream.headers);
  for (const name of ["content-security-policy", "content-security-policy-report-only", "x-frame-options", "cross-origin-opener-policy", "cross-origin-embedder-policy", "cross-origin-resource-policy"]) out.delete(name);
  rewriteCookies(out, id);
  const type = (upstream.headers.get("content-type") || "").toLowerCase();
  if (type.includes("text/html") && mode === "page") {
    const rewriter = new HTMLRewriter()
      .on("head", { element(el) {
        const script = "<script>" + buildCompatibilityScript(target.origin, id) + "</script>";
        el.prepend(script, { html: true });
      }})
      .on("meta[http-equiv]", { element(el) {
        if ((el.getAttribute("http-equiv") || "").toLowerCase() === "content-security-policy") el.remove();
      }})
      .on("base", { element(el) { el.remove(); } })
      .on("a[href],area[href]", { element(el) {
        const raw = el.getAttribute("href");
        if (!raw || /^(#|mailto:|tel:|javascript:|data:)/i.test(raw)) return;
        try { const t = validateTarget(new URL(raw, target).href); el.setAttribute("href", t.origin === target.origin ? proxyPath(id, t) : "/api/jump?sid=" + id + "&url=" + encodeURIComponent(t.href)); } catch {}
      }})
      .on("form[action]", { element(el) {
        const raw = el.getAttribute("action") || target.href;
        try { const t = validateTarget(new URL(raw, target).href); if (t.origin === target.origin) el.setAttribute("action", proxyPath(id, t)); } catch {}
      }})
      .on("img[src],script[src],source[src],video[src],audio[src],link[href]", { element(el) {
        const attr = el.tagName === "link" ? "href" : "src", raw = el.getAttribute(attr);
        if (!raw || /^(data:|blob:|javascript:)/i.test(raw)) return;
        try { const t = validateTarget(new URL(raw, target).href); el.setAttribute(attr, t.origin === target.origin ? proxyPath(id, t) : assetPath(id, t)); } catch {}
      }})
      .on("[srcset]", { element(el) {
        const raw = el.getAttribute("srcset"); if (!raw) return;
        el.setAttribute("srcset", raw.split(",").map(part => { const bits = part.trim().split(/\s+/); try { const t = validateTarget(new URL(bits[0], target).href); bits[0] = t.origin === target.origin ? proxyPath(id, t) : assetPath(id, t); } catch {} return bits.join(" "); }).join(", "));
      }});
    return rewriter.transform(new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out }));
  }
  if (type.includes("text/css")) {
    const rawLength = upstream.headers.get("content-length");
    const length = rawLength !== null && /^\d+$/.test(rawLength) ? Number(rawLength) : Infinity;
    if (length > 0 && length <= MAX_CSS_BYTES) {
      const css = await upstream.text();
      const rewritten = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, quote, raw) => {
        if (/^(data:|blob:|#)/i.test(raw.trim())) return all;
        try { const t = validateTarget(new URL(raw.trim(), target).href); return "url(" + quote + (t.origin === target.origin ? proxyPath(id, t) : assetPath(id, t)) + quote + ")"; } catch { return all; }
      });
      return new Response(rewritten, { status: upstream.status, statusText: upstream.statusText, headers: out });
    }
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(Promise.all([
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Math.floor(Date.now() / 1000)).run(),
      env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(Math.floor(Date.now() / 1000)).run()
    ]));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/session" && request.method === "OPTIONS") return corsPreflight();
    if (url.pathname === "/health") return json({ ok: true, service: "web-gateway", version: "0.1.0" });
    if (url.pathname === "/api/session" && request.method === "POST") {
      let allowed;
      try {
        allowed = await enforceAnonymousLimits(env.DB, request.headers.get("cf-connecting-ip"), {
          perIpLimit: 10, globalLimit: 1200, windowSeconds: 60
        });
      } catch {
        return json({ error: "Gateway storage is temporarily unavailable." }, 503);
      }
      if (!allowed) return json({ error: "Too many connection attempts. Try again in one minute." }, 429);
      try {
        const rawBody = await readRequestTextLimited(request, 8192);
        const body = JSON.parse(rawBody);
        const target = validateTarget(body.url), id = await createSession(env.DB, target.origin, SESSION_TTL);
        return json({ url: proxyPath(id, target), expiresIn: SESSION_TTL }, 201);
      } catch (error) {
        if (error instanceof RangeError) return json({ error: "Request body is too large." }, 413);
        return json({ error: error.message || "Invalid destination." }, 400);
      }
    }
    if (url.pathname === "/api/jump" && request.method === "GET") {
      const sid = url.searchParams.get("sid") || "";
      let allowed;
      try {
        allowed = await enforceAnonymousLimits(env.DB, request.headers.get("cf-connecting-ip"), {
          perIpLimit: 120, globalLimit: 1200, windowSeconds: 60
        });
      } catch {
        return json({ error: "Gateway storage is temporarily unavailable." }, 503);
      }
      if (!allowed) return json({ error: "Rate limit exceeded." }, 429);
      if (!await getSession(env.DB, sid)) return json({ error: "Session expired." }, 410);
      try { const target = validateTarget(url.searchParams.get("url") || ""), id = await createSession(env.DB, target.origin, SESSION_TTL); return Response.redirect(proxyPath(id, target), 302); }
      catch (error) { return json({ error: error.message || "Invalid destination." }, 400); }
    }
    const asset = url.pathname.match(/^\/asset\/([0-9a-f-]{36})$/i);
    if (asset && request.method === "GET") {
      let allowed;
      try {
        allowed = await enforceAnonymousLimits(env.DB, request.headers.get("cf-connecting-ip"), {
          perIpLimit: 120, globalLimit: 1200, windowSeconds: 60
        });
      } catch {
        return json({ error: "Gateway storage is temporarily unavailable." }, 503);
      }
      if (!allowed) return json({ error: "Rate limit exceeded." }, 429);
      if (!await getSession(env.DB, asset[1])) return json({ error: "Session expired." }, 410);
      try { return await fetchTarget(validateTarget(url.searchParams.get("url") || ""), request, asset[1], env, "asset"); }
      catch { return json({ error: "Unable to load this resource." }, 502); }
    }
    const match = url.pathname.match(/^\/s\/([0-9a-f-]{36})(\/.*)?$/i);
    if (match) {
      const id = match[1], session = await getSession(env.DB, id);
      if (!session) return new Response("Session expired. Return to the gateway and reconnect.", { status: 410 });
      try { validateProxyMethod(request.method); } catch { return new Response("Method not allowed", { status: 405 }); }
      let allowed;
      try {
        allowed = await enforceAnonymousLimits(env.DB, request.headers.get("cf-connecting-ip"), {
          perIpLimit: 60, globalLimit: 1200, windowSeconds: 60
        });
      } catch {
        return new Response("Gateway storage is temporarily unavailable.", { status: 503 });
      }
      if (!allowed) return new Response("Rate limit exceeded.", { status: 429 });
      try {
        const target = validateTarget(new URL((match[2] || "/") + url.search, session.origin).href);
        if (target.origin !== session.origin) return new Response("Cross-origin navigation requires a new session.", { status: 403 });
        return await fetchTarget(target, request, id, env, "page");
      } catch (error) { return new Response("Gateway error: " + (error.message || "Request failed"), { status: 502 }); }
    }
    return new Response("Not found", { status: 404 });
  }
};