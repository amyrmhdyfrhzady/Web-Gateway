export function buildCompatibilityScript(origin, sessionId) {
  const config = JSON.stringify({
    origin,
    prefix: "/s/" + sessionId
  });
  return `(() => {
    "use strict";
    const config = ${config};
    const gatewayOrigin = window.location && window.location.origin;
    const rewrite = (value) => {
      if (typeof value !== "string" && !(value instanceof URL)) return value;
      const raw = String(value);
      if (!raw || /^(#|data:|blob:|javascript:|mailto:|tel:)/i.test(raw)) return raw;
      try {
        const target = new URL(raw, config.origin);
        if (target.origin === config.origin) {
          return config.prefix + (target.pathname || "/") + target.search + target.hash;
        }
        if (gatewayOrigin && target.origin === gatewayOrigin) {
          if (target.pathname === config.prefix || target.pathname.startsWith(config.prefix + "/")) return raw;
          return config.prefix + (target.pathname || "/") + target.search + target.hash;
        }
        return raw;
      } catch {
        return raw;
      }
    };

    const nativeFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      if (input instanceof Request) {
        const target = rewrite(input.url);
        if (target === input.url) return nativeFetch(input, init);
        return nativeFetch(new Request(new URL(target, (window.location && window.location.href) || gatewayOrigin).href, input), init);
      }
      return nativeFetch(rewrite(input), init);
    };

    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      return nativeOpen.call(this, method, rewrite(url), ...rest);
    };

    for (const method of ["pushState", "replaceState"]) {
      const nativeMethod = history[method].bind(history);
      history[method] = function(state, title, url) {
        return nativeMethod(state, title, url == null ? url : rewrite(url));
      };
    }

    const nativeWindowOpen = window.open;
    window.open = function(url, ...rest) {
      return nativeWindowOpen.call(window, url == null ? url : rewrite(url), ...rest);
    };
  })();`;
}
