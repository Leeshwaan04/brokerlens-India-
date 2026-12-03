import { describe, expect, it } from "vitest";
import { isSpeculativePrefetch, isUnauthenticatedSystemPath } from "./proxy-guards";

describe("isUnauthenticatedSystemPath", () => {
  it("matches webhooks, crons, health check, and crawler metadata routes", () => {
    for (const p of [
      "/api/health",
      "/api/webhooks/dodo",
      "/api/webhooks/clerk",
      "/api/webhooks/razorpay",
      "/api/cron/sync-eod-prices",
      "/robots.txt",
      "/sitemap.xml",
      "/og.png",
      "/manifest.webmanifest",
      "/apple-icon.png",
    ]) {
      expect(isUnauthenticatedSystemPath(p)).toBe(true);
    }
  });

  it("does not skip Clerk on interactive pages, billing routes, or outbound /go links", () => {
    for (const p of ["/", "/plus", "/trade", "/how-it-works", "/go/zerodha", "/api/billing/dodo/checkout", "/api/orders"]) {
      expect(isUnauthenticatedSystemPath(p)).toBe(false);
    }
  });
});

describe("isSpeculativePrefetch", () => {
  it("flags Chromium Sec-Purpose and legacy Purpose prefetch/prerender GET/HEAD requests", () => {
    expect(isSpeculativePrefetch("GET", new Headers({ "sec-purpose": "prefetch" }))).toBe(true);
    expect(isSpeculativePrefetch("GET", new Headers({ "sec-purpose": "prefetch;prerender" }))).toBe(true);
    expect(isSpeculativePrefetch("HEAD", new Headers({ purpose: "prefetch" }))).toBe(true);
  });

  it("allows normal navigations, Next router prefetches, and POST/non-idempotent requests", () => {
    expect(isSpeculativePrefetch("GET", new Headers())).toBe(false);
    expect(isSpeculativePrefetch("GET", new Headers({ "sec-purpose": "prefetch", "next-router-prefetch": "1" }))).toBe(false);
    expect(isSpeculativePrefetch("POST", new Headers({ "sec-purpose": "prefetch" }))).toBe(false);
  });
});
