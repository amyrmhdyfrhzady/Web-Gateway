const REQUEST_HEADER_ALLOWLIST = new Set([
  "accept", "accept-language", "cache-control", "content-type", "cookie",
  "if-match", "if-modified-since", "if-none-match", "if-unmodified-since",
  "range", "user-agent"
]);
const RESPONSE_HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade"
]);
const REQUEST_HOP_BY_HOP = new Set([
  ...RESPONSE_HOP_BY_HOP, "host", "content-length", "expect"
]);
const MAX_HEADER_COUNT = 64;
const MAX_HEADER_VALUE = 8192;
const MAX_REDIRECTS = 8;

export function createUpstreamHeaders(source, { origin, referer, includeCookies = false } = {}) {
  const headers = new Headers();
  let count = 0;
  for (const [rawName, value] of source) {
    const name = rawName.toLowerCase();
    if (REQUEST_HOP_BY_HOP.has(name) || !REQUEST_HEADER_ALLOWLIST.has(name)) continue;
    if (name === "cookie" && !includeCookies) continue;
    if (value.length > MAX_HEADER_VALUE || ++count > MAX_HEADER_COUNT) continue;
    headers.set(name, value);
  }
  if (origin) headers.set("origin", new URL(origin).origin);
  if (referer) headers.set("referer", new URL(referer).href);
  return headers;
}

export function createDownstreamHeaders(source) {
  const headers = new Headers();
  const connectionTokens = new Set(
    (source.get("connection") || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean)
  );
  for (const [rawName, value] of source) {
    const name = rawName.toLowerCase();
    if (RESPONSE_HOP_BY_HOP.has(name) || connectionTokens.has(name)) continue;
    if (["content-length", "content-encoding"].includes(name)) continue;
    headers.append(name, value);
  }
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

export function validateProxyMethod(method) {
  const normalized = String(method || "").toUpperCase();
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(normalized)) {
    throw new TypeError("This request method is not supported.");
  }
  return normalized;
}

export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

function boundedBody(body, maxBytes = MAX_REQUEST_BODY_BYTES) {
  if (!body) return null;
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Request body exceeds gateway limit.");
          controller.error(new RangeError("Request body exceeds the 2 MiB gateway limit."));
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    }
  });
}

export function createUpstreamRequest(request, targetUrl, { origin, referer, includeCookies = false, signal = request.signal } = {}) {
  const method = validateProxyMethod(request.method);
  const headers = createUpstreamHeaders(request.headers, { origin, referer, includeCookies });
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_REQUEST_BODY_BYTES) {
    throw new RangeError("Request body exceeds the 2 MiB gateway limit.");
  }
  const init = { method, headers, redirect: "manual", signal };
  if (!["GET", "HEAD"].includes(method)) {
    init.body = boundedBody(request.body);
    init.duplex = "half";
  }
  return new Request(targetUrl, init);
}

export function resolveRedirect(location, currentUrl, redirectCount = 0) {
  if (redirectCount >= MAX_REDIRECTS) throw new TypeError("The destination exceeded the redirect limit.");
  if (!location) throw new TypeError("The upstream redirect did not include a location.");
  let target;
  try { target = new URL(String(location).trim(), new URL(currentUrl).href); }
  catch { throw new TypeError("The upstream returned an invalid redirect URL."); }
  if (!["http:", "https:"].includes(target.protocol)) throw new TypeError("The redirect scheme is not supported.");
  if (new URL(currentUrl).protocol === "https:" && target.protocol !== "https:") {
    throw new TypeError("HTTPS-to-HTTP redirects are blocked.");
  }
  return target;
}

export function isRedirectStatus(status) {
  return [301, 302, 303, 307, 308].includes(Number(status));
}

export function mapUpstreamFailure(error) {
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return { status: 504, code: "UPSTREAM_TIMEOUT" };
  return { status: 502, code: "UPSTREAM_UNAVAILABLE" };
}

export const TRANSPORT_LIMITS = Object.freeze({
  maxHeaderCount: MAX_HEADER_COUNT,
  maxHeaderValueBytes: MAX_HEADER_VALUE,
  maxRedirects: MAX_REDIRECTS
});

export async function readRequestTextLimited(request, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("Invalid request body limit.");
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
    throw new RangeError("Request body exceeds the configured limit.");
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Request body exceeds the configured limit.");
        throw new RangeError("Request body exceeds the configured limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
