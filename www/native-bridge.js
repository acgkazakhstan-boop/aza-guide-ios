/* Aza Guide iOS: native bridge. Injected by the app at document start into app.acg-kz.com pages only.
   It changes nothing on the server. Everything here is local to the phone.
   1) the app is not a browser tab: no "open in Safari" gate, no "install" prompt
   2) no Google / Apple sign-in buttons (Guideline 4.8): sign-in stays email + one-time code
   3) haptic tap on the tab bar
   4) native share sheet instead of unreliable downloads and new tabs
   5) external links open in the in-app Safari sheet
   6) offline cache: PUBLIC reference data (country guides, catalogues) and the signed-in user's own read-only screens
      (profile, trips, status). The user's copy lives only in this app's storage and is wiped on sign-out,
      account deletion and sign-in.
   7) small "offline" strip
   8) push notifications (APNs) through window.AzaNative.push, used by the app's Notifications screen
   9) navigator.geolocation answered by the app (CoreLocation, "when in use"): one iOS prompt, no extra WebKit prompt
   10) Premium subscriptions (StoreKit 2) through window.AzaIAP */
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
    // 1.5: Google stays hidden inside the iOS app; "Войти через Apple" (.btn-apple) is shown (native Sign in with Apple).
    ".btn-provider:not(.btn-apple),.divider:has(+ .btn-provider:not(.btn-apple)){display:none!important}" +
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

  /* 6) offline cache. Network first; the saved copy is used only when the request fails (no network). */
  var PUB = "azaguide-public-v1", PRIV = "azaguide-private-v1", MAX_PUB = 160, MAX_PRIV = 60;
  var PUBLIC_RX = /^\/api\/(guides(\/|$)|public\/|meta$|showcase\/|places\/map|countries\/[a-z]+\/(screen|regions\/)|guide\/cities\/|domestic\/cities)/;
  // the signed-in user's own screens, read only. Never documents, photos, chats, payments, staff or admin data.
  var PRIVATE_RX = /^\/api\/(me$|status$|myworld$|mykz(\/|$)|trips$|my\/trips$|tripinfo|requests$|services$|edu\/chain|purpose\/path|kz\/(home|dashboard|world|trips|kz-trips|visas|domestic|cities-wishlist|cities-visited|visited|wishlist|kids))/;
  var nativeFetch = window.fetch.bind(window);
  function classify(input, init) {
    try {
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      var u = new URL(typeof input === "string" ? input : input.url, location.href);
      if (u.origin !== ORIGIN) return null;
      if (method !== "GET") {
        // signing in or out, or deleting the account: forget the previous user's saved screens
        if (/^\/api\/auth\/(logout|verify|login)/.test(u.pathname) || (method === "DELETE" && u.pathname === "/api/me")) { wipePrivate(); }
        return null;
      }
      if (PUBLIC_RX.test(u.pathname)) return { key: u.pathname + u.search, cache: PUB, max: MAX_PUB };
      if (PRIVATE_RX.test(u.pathname)) return { key: u.pathname + u.search, cache: PRIV, max: MAX_PRIV, priv: true };
    } catch (e) {}
    return null;
  }
  function wipePrivate() { try { if (window.caches) caches.delete(PRIV); } catch (e) {} }
  function trim(c, max) { return c.keys().then(function (ks) { return ks.length > max ? Promise.all(ks.slice(0, ks.length - max).map(function (k) { return c.delete(k); })) : 0; }); }
  window.fetch = function (input, init) {
    var k = classify(input, init);
    if (!k || !window.caches) return nativeFetch(input, init);
    var cacheKey = new Request(ORIGIN + k.key);
    return nativeFetch(input, init).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(k.cache).then(function (c) { return c.put(cacheKey, copy).then(function () { return trim(c, k.max); }); }).catch(function () {}); }
      else if (res && res.status === 401 && k.priv) { wipePrivate(); }
      return res;
    }).catch(function (err) {
      return caches.open(k.cache).then(function (c) { return c.match(cacheKey); }).then(function (hit) {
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
  /* 8) push notifications (APNs). The token goes to our server only after the user taps "Enable" on the Notifications screen. */
  var pushReady = false, tokenWait = null;
  function PN() { return plugin("PushNotifications"); }
  function pushInit() {
    if (pushReady) return; var p = PN(); if (!p) return; pushReady = true;
    p.addListener("registration", function (t) { if (tokenWait) { var w = tokenWait; tokenWait = null; clearTimeout(w.t); w.ok({ token: t.value }); } });
    p.addListener("registrationError", function () { if (tokenWait) { var w = tokenWait; tokenWait = null; clearTimeout(w.t); w.no({ message: "Не удалось включить уведомления. Попробуйте позже." }); } });
    // tap on a notification: open the screen from the payload (same-site paths only)
    p.addListener("pushNotificationActionPerformed", function (a) {
      try {
        var u = a && a.notification && a.notification.data && a.notification.data.url;
        if (typeof u === "string" && u.charAt(0) === "/" && u.charAt(1) !== "/") location.href = ORIGIN + u;
      } catch (e) {}
    });
  }
  window.AzaNative = {
    push: {
      permission: function () {
        var p = PN(); if (!p) return Promise.resolve("unsupported");
        return p.checkPermissions().then(function (r) { return r.receive === "granted" ? "granted" : r.receive === "denied" ? "denied" : "prompt"; });
      },
      register: function () {
        var p = PN(); if (!p) return Promise.reject({ message: "Уведомления недоступны на этом устройстве." });
        pushInit();
        return p.requestPermissions().then(function (r) {
          if (r.receive !== "granted") throw { message: "Уведомления не разрешены. Включить можно в настройках iPhone: Aza Guide → Уведомления." };
          return new Promise(function (ok, no) {
            tokenWait = { ok: ok, no: no, t: setTimeout(function () { tokenWait = null; no({ message: "Не удалось включить уведомления. Попробуйте позже." }); }, 15000) };
            p.register();
          });
        });
      }
    }
  };
  pushInit();

  /* 9) geolocation through the app (AzaGeoHandler in CapacitorView.swift). Same API as the browser one. */
  var GEO = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.azaGeo;
  if (GEO) {
    var gSeq = 0, wSeq = 0, gets = {}, watches = {}, lastPos = null;
    var post = function (m) { try { GEO.postMessage(m); } catch (e) {} };
    var posOf = function (d) {
      return { coords: { latitude: d.lat, longitude: d.lng, accuracy: d.acc, altitude: d.alt, altitudeAccuracy: d.altAcc, heading: d.hdg, speed: d.spd }, timestamp: d.ts };
    };
    var errOf = function (code) {
      return { code: code, message: code === 1 ? "User denied Geolocation" : code === 3 ? "Timeout expired" : "Position unavailable",
        PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
    };
    window.__azaGeoCb = function (d) {
      var p = d && d.ok ? posOf(d) : null, e = p ? null : errOf((d && d.code) || 2);
      if (p) lastPos = p;
      ((d && d.ids) || []).forEach(function (id) {
        var g = gets[id]; if (!g) return; delete gets[id]; clearTimeout(g.t);
        try { if (p) g.ok(p); else if (g.no) g.no(e); } catch (x) {}
      });
      Object.keys(watches).forEach(function (k) {
        var w = watches[k]; try { if (p) w.ok(p); else if (w.no) w.no(e); } catch (x) {}
      });
    };
    var getPos = function (ok, no, o) {
      if (typeof ok !== "function") return;
      o = o || {};
      if (lastPos && o.maximumAge > 0 && Date.now() - lastPos.timestamp <= o.maximumAge) { var c = lastPos; setTimeout(function () { ok(c); }, 0); return; }
      var id = ++gSeq, g = { ok: ok, no: no, t: 0 };
      if (o.timeout >= 0 && o.timeout !== Infinity) g.t = setTimeout(function () { if (gets[id]) { delete gets[id]; try { if (no) no(errOf(3)); } catch (x) {} } }, Math.max(o.timeout, 0));
      gets[id] = g;
      post({ op: "get", id: id });
    };
    var poly = {
      getCurrentPosition: getPos,
      watchPosition: function (ok, no) {
        if (typeof ok !== "function") return 0;
        var id = ++wSeq; watches[id] = { ok: ok, no: no };
        post({ op: "watch" });
        return id;
      },
      clearWatch: function (id) {
        delete watches[id];
        if (!Object.keys(watches).length) post({ op: "clear" });
      }
    };
    try { Object.defineProperty(navigator, "geolocation", { value: poly, configurable: true }); } catch (e) {}
  }
  /* 10) Premium: in-app subscriptions through StoreKit 2 (AzaIAPHandler in CapacitorView.swift). Prices come from the App Store.
     The signed transaction is verified by the server (/api/iap/apple/verify); the app finishes it only after that. */
  var IAPH = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.azaIAP;
  if (IAPH) {
    var iSeq = 0, iWait = {}, iSubs = [];
    var iSend = function (op, args) {
      return new Promise(function (ok, no) {
        var id = ++iSeq; iWait[id] = { ok: ok, no: no };
        try { IAPH.postMessage({ op: op, id: id, args: args || {} }); } catch (e) { delete iWait[id]; no({ message: "App Store недоступен" }); }
      });
    };
    window.__azaIapCb = function (id, ok, data) { var w = iWait[id]; if (!w) return; delete iWait[id]; if (ok) w.ok(data); else w.no({ message: (data && data.message) || "App Store" }); };
    window.__azaIapUpdate = function (item) { iSubs.forEach(function (f) { try { f(item); } catch (e) {} }); };
    window.AzaIAP = {
      platform: "ios",
      products: function (ids) { return iSend("products", { ids: ids }); },
      purchase: function (id, token) { return iSend("purchase", { id: id, token: token || "" }); },
      buy: function (id, token) { return iSend("purchase", { id: id, token: token || "" }); },
      restore: function () { return iSend("restore"); },
      finish: function (tid) { return iSend("finish", { tid: String(tid) }); },
      onUpdate: function (f) { iSubs.push(f); iSend("pending").then(function (l) { (l || []).forEach(function (it) { try { f(it); } catch (e) {} }); }).catch(function () {}); }
    };
  }
})();
