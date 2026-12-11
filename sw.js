/* 三才 service worker（2026-12-09 改版）
   - 開 App：先問網路；3 秒沒回應就先用上次存的版本，網路回來後在背景更新，下次開就是新版。
     （舊版一定等網路，訊號差時整個白畫面，等多久就白多久）
   - 帶參數的網址（?go=cast、?go=today）與資料夾網址離線也能開：一律對應到存好的 index.html。
   - Google 字型：樣式表與字型檔存一份直接用，不必每次等 Google；樣式表 30 天才重新問一次。
     連不到 Google 時，2.5 秒後先用手機內建字型（舊版會白畫面約 21 秒）。
   - AI 等 POST 請求、其他網站的請求不經過這裡。
   只有增減 ASSETS 清單時才需要把 CACHE_NAME 加 1。 */
const CACHE_NAME = 'sancai-app-v6';
const FONT_CACHE = 'sancai-fonts-v1';
const ASSETS = [
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  './favicon-32.png',
  './apple-touch-icon.png'
];
const NAV_TIMEOUT = 3000;
const FONT_CSS_TIMEOUT = 2500;
const FONT_CSS_MAX_AGE = 30 * 864e5;
const FONT_MAX_FILES = 300;
const SCOPE = new URL(self.registration.scope);
const INDEX_URL = new URL('./index.html', SCOPE).href;
const STAMP_URL = new URL('./__font_css_time', SCOPE).href;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE_NAME && n !== FONT_CACHE).map((n) => caches.delete(n)));
    // 舊版把 Google 字型和主程式存在一起：字型檔搬到字型快取（不用重新下載），其他外部項目刪掉
    try {
      const main = await caches.open(CACHE_NAME);
      const fonts = await caches.open(FONT_CACHE);
      for (const req of await main.keys()) {
        const u = new URL(req.url);
        if (u.origin === self.location.origin) continue;
        const res = await main.match(req);
        if (res && u.hostname === 'fonts.gstatic.com') await fonts.put(req, res);
        await main.delete(req);
      }
    } catch (e) {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') event.respondWith(onNavigate(event, url));
    else event.respondWith(onAsset(event));
    return;
  }
  if (url.hostname === 'fonts.googleapis.com') { event.respondWith(onFontCss(event)); return; }
  if (url.hostname === 'fonts.gstatic.com') { event.respondWith(onFontFile(event)); return; }
});

function isAppPage(url) {
  return url.pathname === SCOPE.pathname || url.pathname === SCOPE.pathname + 'index.html';
}

/* 開 App：網路優先，但最多等 NAV_TIMEOUT；網路晚到的新版在背景存起來 */
async function onNavigate(event, url) {
  const req = event.request;
  const key = isAppPage(url) ? INDEX_URL : req;
  const cache = await caches.open(CACHE_NAME);
  let stored;
  event.waitUntil(new Promise((r) => { stored = r; }));
  const network = fetch(req).then((res) => {
    if (res && res.ok && res.type === 'basic') cache.put(key, res.clone()).then(stored, stored);
    else stored();
    return res;
  }, (err) => { stored(); throw err; });
  const fromCache = () => cache.match(key).then((r) => r || cache.match(req, { ignoreSearch: true }));
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (settled || !r) return false; settled = true; resolve(r); return true; };
    const timer = setTimeout(() => { fromCache().then(done); }, NAV_TIMEOUT);
    network.then((res) => {
      if (res.ok) { clearTimeout(timer); done(res); return; }
      fromCache().then((r) => { clearTimeout(timer); if (!done(r)) done(res); });
    }, () => {
      clearTimeout(timer);
      fromCache().then((r) => { if (!done(r) && !settled) { settled = true; resolve(Response.error()); } });
    });
  });
}

/* 圖示、manifest：先用存好的，背景更新 */
async function onAsset(event) {
  const req = event.request;
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(req, { ignoreSearch: true });
  const network = fetch(req).then((res) => {
    if (res && res.ok && res.type === 'basic') event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
    return res;
  });
  if (hit) { event.waitUntil(network.then(() => {}, () => {})); return hit; }
  return network.catch(() => Response.error());
}

/* Google 字型樣式表：有存就直接用（30 天才更新一次）；沒存而且 Google 很慢時先回空的，用內建字型 */
async function onFontCss(event) {
  const req = event.request;
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(req);
  const refresh = () => fetch(req).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) {
      return cache.put(req, res.clone())
        .then(() => cache.put(STAMP_URL, new Response(String(Date.now()))))
        .catch(() => {}).then(() => res);
    }
    return res;
  });
  if (hit) {
    const stamp = await cache.match(STAMP_URL);
    const t = stamp ? Number(await stamp.text()) : 0;
    if (!(Date.now() - t < FONT_CSS_MAX_AGE)) event.waitUntil(refresh().catch(() => {}));
    return hit;
  }
  const net = refresh();
  event.waitUntil(net.catch(() => {}));
  const empty = () => new Response('', { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
  return Promise.race([
    net.catch(empty),
    new Promise((r) => setTimeout(() => r(empty()), FONT_CSS_TIMEOUT))
  ]);
}

/* Google 字型檔：網址固定不變，有存就用；最多存 FONT_MAX_FILES 個 */
async function onFontFile(event) {
  const req = event.request;
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && res.ok) event.waitUntil(cache.put(req, res.clone()).then(() => trimFonts(cache)).catch(() => {}));
    return res;
  } catch (e) {
    return Response.error();
  }
}

async function trimFonts(cache) {
  const keys = (await cache.keys()).filter((r) => r.url.indexOf('fonts.gstatic.com') >= 0);
  if (keys.length > FONT_MAX_FILES) {
    await Promise.all(keys.slice(0, keys.length - FONT_MAX_FILES).map((k) => cache.delete(k)));
  }
}
