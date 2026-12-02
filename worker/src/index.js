const SESSION_TTL = 3600;
const MAX_URL_LENGTH = 4096;
const MAX_CSS_BYTES = 1048576;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

function validateTarget(input) {
  if (typeof input !== "string" || input.length > MAX_URL_LENGTH) throw new Error("Invalid URL.");
  let target;
  try { target = new URL(input); } catch { throw new Error("Enter a valid URL including https:// or http://."); }
  if (!["http:", "https:"].includes(target.protocol)) throw new Error("Only HTTP and HTTPS are supported.");
  if (target.username || target.password) throw new Error("URLs containing credentials are not allowed.");
  if (target.port && !["80", "443"].includes(target.port)) throw new Error("Only standard web ports are allowed.");
  const host = target.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes(":") || /^[0-9.]+$/.test(host) || !host.includes(".") || host.length > 253) throw new Error("A public hostname is required; IP addresses are blocked.");
  const blocked = ["localhost", "local", "internal", "test", "invalid", "example", "onion", "home", "lan"];
  if (blocked.some(s => host === s || host.endsWith("." + s)) || ["metadata.google.internal", "metadata.google", "instance-data"].includes(host)) throw new Error("This hostname is blocked.");
  target.hash = "";
  return target;
}

async function createSession(origin, env) {
  const id = crypto.randomUUID();
  await env.SESSIONS.put("s:" + id, JSON.stringify({ origin, createdAt: Date.now() }), { expirationTtl: SESSION_TTL });
  return id;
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
  const headers = new Headers(request.headers);
  for (const name of ["host", "cf-connecting-ip", "x-forwarded-for", "x-real-ip", "cf-ray", "cf-visitor", "accept-encoding", "origin"]) headers.delete(name);
  if (mode === "asset") { headers.delete("cookie"); headers.delete("authorization"); headers.delete("referer"); }
  else if (request.headers.has("referer")) headers.set("referer", target.origin + "/");
  const method = mode === "asset" ? "GET" : request.method;
  const init = { method, headers, redirect: "manual" };
  if (!["GET", "HEAD"].includes(method)) init.body = request.body;
  const upstream = await fetch(target.href, init);
  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location");
    if (location) {
      const next = validateTarget(new URL(location, target).href);
      const nextId = next.origin === target.origin ? id : await createSession(next.origin, env);
      return Response.redirect(proxyPath(nextId, next), upstream.status);
    }
  }
  const out = new Headers(upstream.headers);
  for (const name of ["content-length", "connection", "transfer-encoding", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade", "content-security-policy", "content-security-policy-report-only", "x-frame-options", "cross-origin-opener-policy", "cross-origin-embedder-policy", "cross-origin-resource-policy"]) out.delete(name);
  rewriteCookies(out, id);
  const type = (upstream.headers.get("content-type") || "").toLowerCase();
  if (type.includes("text/html") && mode === "page") {
    const rewriter = new HTMLRewriter()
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
    const length = Number(upstream.headers.get("content-length") || 0);
    if (length <= MAX_CSS_BYTES) {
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
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true, service: "web-gateway", version: "0.1.0" });
    if (url.pathname === "/api/session" && request.method === "POST") {
      const ip = request.headers.get("cf-connecting-ip") || "unknown";
      const key = "rl:" + ip, count = Number(await env.SESSIONS.get(key) || 0);
      if (count >= 10) return json({ error: "Too many connection attempts. Try again in one minute." }, 429);
      await env.SESSIONS.put(key, String(count + 1), { expirationTtl: 60 });
      try {
        const body = await request.json(), target = validateTarget(body.url), id = await createSession(target.origin, env);
        return json({ url: proxyPath(id, target), expiresIn: SESSION_TTL }, 201);
      } catch (error) { return json({ error: error.message || "Invalid destination." }, 400); }
    }
    if (url.pathname === "/api/jump" && request.method === "GET") {
      const sid = url.searchParams.get("sid") || "";
      if (!await env.SESSIONS.get("s:" + sid)) return json({ error: "Session expired." }, 410);
      try { const target = validateTarget(url.searchParams.get("url") || ""), id = await createSession(target.origin, env); return Response.redirect(proxyPath(id, target), 302); }
      catch (error) { return json({ error: error.message || "Invalid destination." }, 400); }
    }
    const asset = url.pathname.match(/^\/asset\/([0-9a-f-]{36})$/i);
    if (asset && request.method === "GET") {
      if (!await env.SESSIONS.get("s:" + asset[1])) return json({ error: "Session expired." }, 410);
      try { return await fetchTarget(validateTarget(url.searchParams.get("url") || ""), request, asset[1], env, "asset"); }
      catch { return json({ error: "Unable to load this resource." }, 502); }
    }
    const match = url.pathname.match(/^\/s\/([0-9a-f-]{36})(\/.*)?$/i);
    if (match) {
      const id = match[1], session = await env.SESSIONS.get("s:" + id, "json");
      if (!session) return new Response("Session expired. Return to the gateway and reconnect.", { status: 410 });
      if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
      try {
        const target = validateTarget(new URL((match[2] || "/") + url.search, session.origin).href);
        if (target.origin !== session.origin) return new Response("Cross-origin navigation requires a new session.", { status: 403 });
        return await fetchTarget(target, request, id, env, "page");
      } catch (error) { return new Response("Gateway error: " + (error.message || "Request failed"), { status: 502 }); }
    }
    return new Response("Not found", { status: 404 });
  }
};