// Edge request classification helpers for proxy.ts.

const UNAUTHENTICATED_EXACT_PATHS = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/og.png",
  "/manifest.webmanifest",
  "/apple-icon.png",
  "/api/health",
]);

/** Routes authenticated by webhook signatures, CRON_SECRET, or completely public static metadata. */
export function isUnauthenticatedSystemPath(pathname: string): boolean {
  return (
    UNAUTHENTICATED_EXACT_PATHS.has(pathname) ||
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/cron/")
  );
}

/** True for browser speculative prefetches/prerenders (not Next.js client router fetches). */
export function isSpeculativePrefetch(method: string, headers: Pick<Headers, "get">): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (headers.get("next-router-prefetch")) return false;
  const purpose = headers.get("sec-purpose") ?? headers.get("purpose") ?? "";
  return /\bprefetch\b/i.test(purpose);
}
