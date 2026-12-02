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

export async function createSession(db, origin, ttlSeconds = 3600, now = Math.floor(Date.now() / 1000)) {
  const id = crypto.randomUUID();
  await db.prepare(
    "INSERT INTO sessions (id, origin, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(id, origin, now, now + ttlSeconds).run();
  return id;
}

export async function getSession(db, id, now = Math.floor(Date.now() / 1000)) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return db.prepare(
    "SELECT id, origin, created_at, expires_at FROM sessions WHERE id = ? AND expires_at > ? LIMIT 1"
  ).bind(id, now).first();
}

export async function hashClientAddress(address) {
  const bytes = new TextEncoder().encode(String(address || "unknown"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function consumeRateLimits(db, buckets, {
  limit = 60,
  windowSeconds = 60,
  now = Math.floor(Date.now() / 1000)
} = {}) {
  const statements = buckets.map(bucket => db.prepare(RATE_UPSERT)
    .bind(bucket, now, now + windowSeconds * 2, windowSeconds, windowSeconds));
  const results = await db.batch(statements);
  return results.every(result => Number(result.results?.[0]?.request_count ?? result.meta?.changes ?? 0) <= limit);
}

export async function enforceAnonymousLimits(db, clientAddress, {
  perIpLimit = 60,
  globalLimit = 1200,
  windowSeconds = 60,
  now = Math.floor(Date.now() / 1000)
} = {}) {
  const addressHash = await hashClientAddress(clientAddress);
  const allowed = await consumeRateLimits(db, [
    "ip:" + addressHash,
    "global"
  ], { limit: perIpLimit, windowSeconds, now });
  if (!allowed) return false;
  return true;
}
