const RATE_UPSERT = `
INSERT INTO rate_limits (bucket, window_start, request_count, expires_at)
VALUES (?, ?, 1, ?)
ON CONFLICT(bucket) DO UPDATE SET
  request_count = CASE
    WHEN rate_limits.window_start <= excluded.window_start - ? THEN 1
    ELSE rate_limits.request_count + 1
  END,
  window_start = CASE
    WHEN rate_limits.window_start <= excluded.window_start - ? THEN excluded.window_start
    ELSE rate_limits.window_start
  END,
  expires_at = excluded.expires_at
RETURNING request_count
`;

const MAX_TTL_SECONDS = 86400 * 30;
const MAX_BUCKETS_PER_CHECK = 8;

function validNow(now) {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid timestamp.");
  return now;
}

export async function createSession(db, origin, ttlSeconds = 3600, now = Math.floor(Date.now() / 1000)) {
  validNow(now);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > MAX_TTL_SECONDS) {
    throw new TypeError("Invalid session lifetime.");
  }
  const parsed = new URL(origin);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password) {
    throw new TypeError("Invalid session origin.");
  }
  const id = crypto.randomUUID();
  await db.prepare(
    "INSERT INTO sessions (id, origin, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(id, parsed.origin, now, now + ttlSeconds).run();
  return id;
}

export async function getSession(db, id, now = Math.floor(Date.now() / 1000)) {
  validNow(now);
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
  return db.prepare(
    "SELECT id, origin, created_at, expires_at FROM sessions WHERE id = ? AND expires_at > ? LIMIT 1"
  ).bind(id, now).first();
}

export async function hashClientAddress(address) {
  const value = typeof address === "string" && address.length <= 128 ? address.trim() : "";
  const bytes = new TextEncoder().encode(value || "unknown");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function consumeRateLimits(db, buckets, {
  windowSeconds = 60,
  now = Math.floor(Date.now() / 1000)
} = {}) {
  validNow(now);
  if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86400) {
    throw new TypeError("Invalid rate-limit window.");
  }
  if (!Array.isArray(buckets) || buckets.length === 0 || buckets.length > MAX_BUCKETS_PER_CHECK) {
    throw new TypeError("Invalid rate-limit buckets.");
  }
  const seen = new Set();
  for (const bucket of buckets) {
    if (!bucket || typeof bucket.key !== "string" || bucket.key.length < 1 || bucket.key.length > 256 ||
        !Number.isInteger(bucket.limit) || bucket.limit < 1 || bucket.limit > 10000000 ||
        seen.has(bucket.key)) throw new TypeError("Invalid rate-limit bucket.");
    seen.add(bucket.key);
  }

  const statements = buckets.map(({ key }) => db.prepare(RATE_UPSERT)
    .bind(key, now, now + windowSeconds * 2, windowSeconds, windowSeconds).all());
  const results = await db.batch(statements);
  return results.every((result, index) => {
    const count = Number(result.results?.[0]?.request_count);
    return Number.isSafeInteger(count) && count <= buckets[index].limit;
  });
}

export async function enforceAnonymousLimits(db, clientAddress, {
  perIpLimit = 60,
  globalLimit = 1200,
  windowSeconds = 60,
  now = Math.floor(Date.now() / 1000)
} = {}) {
  if (!Number.isInteger(perIpLimit) || perIpLimit < 1 ||
      !Number.isInteger(globalLimit) || globalLimit < 1) {
    throw new TypeError("Invalid anonymous rate limits.");
  }
  const addressHash = await hashClientAddress(clientAddress);
  return consumeRateLimits(db, [
    { key: "ip:" + addressHash, limit: perIpLimit },
    { key: "global", limit: globalLimit }
  ], { windowSeconds, now });
}
