// BrokerLens Virtual Trading: the installed app's service worker.
//
// Its only job is an offline screen. Every page here is per-user and live, so
// nothing else is cached: page loads go to the network as usual (with
// navigation preload, so there is no added wait), and only when the network
// fails is /offline.html shown instead of the browser's own error page.
// Registered only when the app runs installed (components/AppInstall.tsx).
//
// To retire it, replace this file with one that calls
// self.registration.unregister() in "activate" and deploy.

const CACHE = "offline-v2";
const OFFLINE_URL = "/offline.html";
const ICON_URL = "/icons/icon-192.png";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Cloudflare's static hosting redirects /offline.html to /offline. A
      // response that went through a redirect cannot answer a page load, so
      // a fresh copy of the page is stored instead of the fetched response.
      const page = await fetch(new Request(OFFLINE_URL, { cache: "reload" }));
      if (!page.ok) throw new Error(`offline page ${page.status}`);
      await cache.put(OFFLINE_URL, new Response(await page.blob(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }));
      await cache.add(new Request(ICON_URL, { cache: "reload" }));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const preloaded = await event.preloadResponse;
          if (preloaded) return preloaded;
          return await fetch(request);
        } catch {
          return (await caches.match(OFFLINE_URL)) ?? Response.error();
        }
      })(),
    );
    return;
  }
  // The offline screen's own icon; everything else goes straight to the network.
  if (request.method === "GET" && new URL(request.url).pathname === ICON_URL) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) ?? Response.error()));
  }
});
