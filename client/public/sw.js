// COUNT DOWN STUDIO Service Worker
// Lives at <BASE_PATH>sw.js. On GitHub Pages BASE_PATH is "/count-down-studio/".
// We derive BASE_PATH from self.location so the same file works for local dev
// (BASE_PATH = "/") and any other future deployment subpath.

const CACHE_NAME = "songcountdown-v85";
const BASE_PATH = self.location.pathname.replace(/sw\.js$/, "");

const PRECACHE_URLS = [
  BASE_PATH,
  BASE_PATH + "manifest.json",
  BASE_PATH + "icon-192.png",
  BASE_PATH + "icon-512.png",
];

const ASSETS_PREFIX = BASE_PATH + "assets/";

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ASSET_URL_REGEX = new RegExp(
  '(?:src|href)="(' + escapeRegExp(ASSETS_PREFIX) + '[^"]+)"',
  "g",
);
// C7: Vite の動的 import はビルド後 `import("./chunk-xxx.js")` という
// 相対パスになる（BASE 付き絶対パスではない）。旧正規表現は一件もマッチせず
// チャンク先読みが全部死にコードだった — デプロイ直後のリロード保留中タブで
// Excel 取り込みや Firebase 機能を初めて使うとロード失敗する原因。
// 相対 "./" を拾って assets/ 配下として解決する。
const CHUNK_IMPORT_REGEX = /import\(["']\.\/([^"']+)["']\)/g;

// 画面を開くのに要る物（本体・見た目・後から読む部品）を全部そろえる。
// 1 つでも取れなければ失敗にして、今の版をそのまま使い続ける。以前は古い控えを
// 消してから取りに行っていたので、途中で電波が切れると、次に電波の無い所で
// 開いた時に真っ白になった。
async function precacheAll() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(PRECACHE_URLS.filter((u) => u !== BASE_PATH));

  const page = await fetch(BASE_PATH, { cache: "no-store" });
  if (!page.ok) throw new Error("page " + page.status);
  const html = await page.clone().text();

  const done = new Set();
  const getAsset = async (url) => {
    if (done.has(url)) return;
    done.add(url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(url + " " + res.status);
    await cache.put(url, res.clone());
    if (!url.endsWith(".js")) return;
    const js = await res.text();
    await Promise.all(
      [...js.matchAll(CHUNK_IMPORT_REGEX)].map((m) => getAsset(ASSETS_PREFIX + m[1])),
    );
  };
  const assets = [...html.matchAll(ASSET_URL_REGEX)].map((m) => m[1]);
  if (assets.length === 0) throw new Error("no assets in page");
  await Promise.all(assets.map(getAsset));

  // 入口は最後。ここまで来た時だけ、この版で開けるようになる。
  await cache.put(BASE_PATH, page);
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheAll().then(() => self.skipWaiting()));
});

// 自分より古い版の控えだけを消す。同じ住所（nrs2013.github.io）のほかのアプリの
// 控えと、いま届いている途中の新しい版の控えには触らない。
const versionOf = (key) => Number((key.match(/^songcountdown-v(\d+)$/) || [])[1] || 0);
async function dropOlderCaches() {
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((key) => versionOf(key) > 0 && versionOf(key) < versionOf(CACHE_NAME))
      .map((key) => caches.delete(key)),
  );
}

// 控えは必ず自分の版から探す（古い版が残っていても混ざらない）
const fromCache = (key) => caches.open(CACHE_NAME).then((cache) => cache.match(key));

self.addEventListener("activate", (event) => {
  event.waitUntil(dropOlderCaches().then(() => self.clients.claim()));
});

// 画面を開く時は新しい版を優先する。ただし会場の「つながっているのに遅い」
// 電波で出力窓が白いまま待たされないよう、3 秒で手元の控えに切り替える。
const PAGE_TIMEOUT_MS = 3000;

async function openPage(request) {
  const cached = () => fromCache(BASE_PATH);
  // 入れ替えの直後に、前の版が控えを作り直している事がある
  dropOlderCaches().catch(() => {});
  const network = fetch(request).then(async (response) => {
    if (response && response.status === 200) {
      const clone = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(BASE_PATH, clone)).catch(() => {});
    }
    return response;
  });
  // 控えを返した後に失敗しても騒がない
  network.catch(() => {});

  const slow = new Promise((resolve) => setTimeout(resolve, PAGE_TIMEOUT_MS)).then(cached);
  try {
    return (await Promise.race([network, slow])) || (await network);
  } catch {
    return (
      (await cached()) ||
      new Response("Offline - please connect to the internet and reload", {
        status: 503,
        headers: { "Content-Type": "text/plain" },
      })
    );
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET") return;
  if (url.protocol === "chrome-extension:") return;

  if (request.mode === "navigate") {
    event.respondWith(openPage(request));
    return;
  }

  const cacheKey = url.origin === self.location.origin
    ? url.pathname + url.search
    : request.url;

  if (url.pathname.startsWith(ASSETS_PREFIX)) {
    event.respondWith(
      fromCache(cacheKey).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
          }
          return response;
        }).catch(() => new Response("", { status: 503 }));
      })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && url.origin === self.location.origin) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
        }
        return response;
      })
      .catch(() => {
        return fromCache(cacheKey).then((cached) => {
          if (cached) return cached;
          return fromCache(request).then((cachedByReq) => {
            if (cachedByReq) return cachedByReq;
            return new Response("", { status: 503 });
          });
        });
      })
  );
});
