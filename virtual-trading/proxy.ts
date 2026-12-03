// Next.js 16 renamed middleware.js to proxy.js (same mechanism, new file
// name). clerkMiddleware() returns a standard proxy-shaped handler.
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { isDevAuth } from "@/lib/session";
import { CAMPAIGN_COOKIE, encodeCampaign } from "@/lib/campaign";
import { isSpeculativePrefetch, isUnauthenticatedSystemPath } from "@/lib/proxy-guards";
import { APP_URL } from "@/lib/site";

const isPublicRoute = createRouteMatcher([
  "/",
  "/privacy",
  "/how-it-works",
  "/robots.txt",
  "/sitemap.xml",
  "/og.png",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/go/(.*)",
  "/api/webhooks/clerk",
  "/api/webhooks/razorpay",
  "/api/webhooks/dodo",
  "/api/cron/(.*)",
  "/api/health",
]);

const clerk = clerkMiddleware(
  async (auth, req) => {
    if (!isPublicRoute(req)) {
      await auth.protect();
    }
  },
  // Accept session tokens issued for this app's own origin only, so a token
  // from another *.brokerlens.in site is not honoured here.
  { authorizedParties: [APP_URL] },
);

// Arriving with utm_* tags: keep just the tags for 30 minutes so the
// campaign is still known when the visitor finishes signing up.
function rememberCampaign(req: NextRequest, res: Response | void | null | undefined) {
  const tags = encodeCampaign(req.nextUrl.searchParams);
  if (!tags || !(res instanceof NextResponse)) return res;
  res.cookies.set(CAMPAIGN_COOKIE, tags, {
    maxAge: 1800,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
  return res;
}

// Pages answer GET and HEAD, and POST for server actions. Anything else (PUT,
// PATCH, DELETE, TRACE, ...) is refused here, so a page never "succeeds" at a
// method it does not implement. API routes define their own methods.
const PAGE_METHODS = new Set(["GET", "HEAD", "POST", "OPTIONS"]);

export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  if (!req.nextUrl.pathname.startsWith("/api/") && !PAGE_METHODS.has(req.method)) {
    return new NextResponse(null, { status: 405, headers: { Allow: "GET, HEAD, POST, OPTIONS" } });
  }
  // Drop background speculative prefetches (e.g. Cloudflare Speed Brain / Chromium preloading)
  // before running Clerk or Postgres so free-tier Worker CPU is reserved for real navigations.
  if (isSpeculativePrefetch(req.method, req.headers)) {
    return new NextResponse(null, { status: 406, headers: { "Cache-Control": "no-store", Vary: "Sec-Purpose, Purpose" } });
  }
  // Webhooks, crons, health checks, and static metadata never use Clerk auth or campaign cookies.
  if (isUnauthenticatedSystemPath(req.nextUrl.pathname)) {
    return NextResponse.next();
  }
  // Local development without a Clerk instance (see lib/session.ts). Never
  // true in a production build.
  if (isDevAuth()) return rememberCampaign(req, NextResponse.next());
  return rememberCampaign(req, await clerk(req, event));
}

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
