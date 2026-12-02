const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);
const BLOCKED_SUFFIXES = [
  "localhost", "local", "internal", "test", "invalid", "example",
  "onion", "home", "lan", "localdomain"
];
const BLOCKED_HOSTS = new Set([
  "metadata.google.internal", "metadata.google", "instance-data",
  "metadata.azure.internal"
]);

function isIPv4Literal(host) {
  const parts = host.split(".");
  return parts.length === 4 && parts.every(part => /^\\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isIPv6Literal(host) {
  return host.includes(":") || /^\\[[0-9a-f:.]+\\]$/i.test(host);
}

function isBlockedHostname(host) {
  if (!host || host.length > 253) return true;
  if (isIPv4Literal(host) || isIPv6Literal(host)) return true;
  if (!host.includes(".") || BLOCKED_HOSTS.has(host)) return true;
  if (BLOCKED_SUFFIXES.some(suffix => host === suffix || host.endsWith("." + suffix))) return true;
  if (!/^[a-z0-9.-]+$/.test(host)) return true;
  if (host.split(".").some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) return true;
  return false;
}

export function parsePublicHttpUrl(input, base) {
  if (typeof input !== "string" || input.length === 0 || input.length > 4096) {
    throw new TypeError("Invalid URL length.");
  }

  let url;
  try {
    url = base === undefined ? new URL(input) : new URL(input, base);
  } catch {
    throw new TypeError("A valid absolute HTTP(S) URL is required.");
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) throw new TypeError("Only HTTP and HTTPS destinations are allowed.");
  if (url.username || url.password) throw new TypeError("URLs containing credentials are not allowed.");
  if (!ALLOWED_PORTS.has(url.port)) throw new TypeError("Only standard web ports are allowed.");

  const hostname = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.$/, "");
  if (isBlockedHostname(hostname)) throw new TypeError("This destination is not allowed.");

  url.hash = "";
  return url;
}

export function assertSameOrigin(target, expectedOrigin) {
  if (target.origin !== expectedOrigin) {
    throw new TypeError("Cross-origin requests require a separately validated session.");
  }
  return target;
}
