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

    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    const showChallengeNotice = () => {
      const text = (document.title + " " + (document.body?.innerText || "")).slice(0, 12000).toLowerCase();
      const challenge = /unusual traffic|verify you are human|verify you're human|recaptcha|captcha|invalid domain for site key|our systems have detected/.test(text);
      if (!challenge || document.getElementById("gateway-challenge-notice")) return;
      const notice = document.createElement("div");
      notice.id = "gateway-challenge-notice";
      notice.setAttribute("role", "status");
      notice.textContent = "This website requires a security check. The original site's CAPTCHA may not work inside a proxy domain. Open the destination directly or use its official verification flow.";
      notice.style.cssText = "position:fixed;z-index:2147483647;top:0;left:0;right:0;padding:12px 16px;background:#fff3cd;color:#664d03;border-bottom:1px solid #ffecb5;font:14px/1.5 system-ui,sans-serif;text-align:center;box-shadow:0 2px 8px #0002";
      (document.body || document.documentElement).prepend(notice);
    };
    const scanChallenge = () => { try { showChallengeNotice(); } catch {} };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scanChallenge, { once: true });
    else scanChallenge();
    new MutationObserver(scanChallenge).observe(document.documentElement, { childList: true, subtree: true });
    }
  })();`;
}
