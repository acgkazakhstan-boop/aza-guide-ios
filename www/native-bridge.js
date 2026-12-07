/* Aza Guide iOS: native bridge. Injected by the app at document start into app.acg-kz.com pages only.
   It changes nothing on the server. Everything here is local to the phone.
   1) the app is not a browser tab: no "open in Safari" gate, no "install" prompt
   2) no Google / Apple sign-in buttons (Guideline 4.8): sign-in stays email + one-time code
   3) haptic tap on the tab bar
   4) native share sheet instead of unreliable downloads and new tabs
   5) external links open in the in-app Safari sheet
   6) offline cache for PUBLIC reference data (country guides, public catalogues); never user data
   7) small "offline" strip */
(function () {
  "use strict";
  if (window.__azaBridge) return;
  window.__azaBridge = true;
  var ORIGIN = location.origin;
  var LANG = function () { try { return localStorage.getItem("acg_lang") === "kk" ? "kk" : "ru"; } catch (e) { return "ru"; } };
  var T = {
    offline: { ru: "Нет сети. Показаны сохранённые разделы.", kk: "Желі жоқ. Сақталған бөлімдер көрсетілген." },
    shareFail: { ru: "Не удалось открыть файл", kk: "Файлды ашу мүмкін болмады" }
  };
  var plugin = function (n) { var c = window.Capacitor; return c && c.Plugins && c.Plugins[n]; };

  /* 1) behave like an installed app */
  try { Object.defineProperty(navigator, "standalone", { value: true, configurable: true }); } catch (e) {}

  /* 2) no third-party sign-in buttons inside the iOS app */
  var css = document.createElement("style");
  css.textContent =
    ".btn-provider,.divider:has(+ .btn-provider){display:none!important}" +
    "html{-webkit-touch-callout:none}" +
    "#azb-off{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 8px);z-index:99999;background:#173a5e;color:#fff;" +
    "font:600 13px/1.3 -apple-system,Arial,sans-serif;padding:9px 12px;border-radius:12px;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,.2);" +
    "transform:translateY(-140%);transition:transform .25s}#azb-off.on{transform:none}";
  function whenRoot(fn) {
    if (document.documentElement) return fn();
    var mo = new MutationObserver(function () { if (document.documentElement) { mo.disconnect(); fn(); } });
    mo.observe(document, { childList: true });
  }
  whenRoot(function () { (document.head || document.documentElement).appendChild(css); });

  /* 3) haptics on tab bar and primary buttons */
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest && e.target.closest("nav.tabs a.tab, .btn");
    var h = el && plugin("Haptics");
    if (h) { try { h.impact({ style: "LIGHT" }); } catch (x) {} }
  }, true);

  /* 4+5) files and links */
  function toast(msg) { try { if (window.toast) return window.toast(msg); } catch (e) {} }
  function shareFile(url) {
    return fetch(url, { credentials: "include" }).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      var ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.indexOf("text/html") === 0) { location.href = url; return; }
      var cd = r.headers.get("content-disposition") || "", m = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
      var name = m ? decodeURIComponent(m[1]) : (url.split("?")[0].split("/").pop() || "file");
      return r.blob().then(function (b) {
        var f = new File([b], name, { type: b.type || ct || "application/octet-stream" });
        if (navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f] });
        location.href = URL.createObjectURL(b);
      });
    });
  }
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a || e.defaultPrevented) return;
    var u; try { u = new URL(a.href, location.href); } catch (x) { return; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return; // tel:, mailto: stay native
    if (u.origin !== ORIGIN) { // partner sites, Kaspi, Freedom Pay: in-app Safari sheet
      var b = plugin("Browser");
      if (b) { e.preventDefault(); b.open({ url: u.href }); }
      return;
    }
    var isFile = a.hasAttribute("download") || /\.(ics|pdf|png|jpe?g|docx?|xlsx?)(\?|$)/i.test(u.pathname) || /\/(calendar|file|download|export)(\/|\.|$)/i.test(u.pathname);
    if (isFile || a.target === "_blank") {
      e.preventDefault();
      shareFile(u.href).catch(function (err) { if (!err || err.name !== "AbortError") toast(T.shareFail[LANG()]); });
    }
  }, true);
  /* share polyfill for text/url when navigator.share is missing */
  if (!navigator.share) {
    navigator.share = function (d) {
      var s = plugin("Share");
      if (!s) return Promise.reject(new DOMException("unsupported", "NotSupportedError"));
      return s.share({ title: d.title, text: d.text, url: d.url, dialogTitle: d.title });
    };
  }

  /* 6) offline cache: public reference data only */
  var CACHE = "azaguide-public-v1", MAX = 120;
  var PUBLIC_RX = /^\/api\/(guides(\/|$)|public\/|meta$)/;
  var nativeFetch = window.fetch.bind(window);
  function isPublicGet(input, init) {
    try {
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      if (method !== "GET") return null;
      var u = new URL(typeof input === "string" ? input : input.url, location.href);
      if (u.origin !== ORIGIN || !PUBLIC_RX.test(u.pathname)) return null;
      return u.pathname + u.search;
    } catch (e) { return null; }
  }
  function trim(c) { return c.keys().then(function (ks) { return ks.length > MAX ? Promise.all(ks.slice(0, ks.length - MAX).map(function (k) { return c.delete(k); })) : 0; }); }
  window.fetch = function (input, init) {
    var key = isPublicGet(input, init);
    if (!key || !window.caches) return nativeFetch(input, init);
    var cacheKey = new Request(ORIGIN + key);
    return nativeFetch(input, init).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { return c.put(cacheKey, copy).then(function () { return trim(c); }); }).catch(function () {}); }
      return res;
    }).catch(function (err) {
      return caches.open(CACHE).then(function (c) { return c.match(cacheKey); }).then(function (hit) {
        if (hit) { strip(true); return hit; }
        throw err;
      }).catch(function () { throw err; });
    });
  };

  /* 7) offline strip */
  var strip$ = null, hideT = null;
  function strip(on) {
    if (!document.body) return;
    if (!strip$) { strip$ = document.createElement("div"); strip$.id = "azb-off"; strip$.setAttribute("role", "status"); document.body.appendChild(strip$); }
    strip$.textContent = T.offline[LANG()];
    strip$.classList.toggle("on", !!on);
    clearTimeout(hideT);
    if (on) hideT = setTimeout(function () { strip$ && strip$.classList.remove("on"); }, 4000);
  }
  window.addEventListener("offline", function () { strip(true); });
  window.addEventListener("online", function () { strip(false); });
  document.addEventListener("DOMContentLoaded", function () { if (navigator.onLine === false) strip(true); });
})();
