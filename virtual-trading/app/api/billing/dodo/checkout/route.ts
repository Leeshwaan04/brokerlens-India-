import { NextResponse } from "next/server";
import { and, count, eq, gte } from "drizzle-orm";
import { crossSiteRejection } from "@/lib/request-guard";
import { ensureUserRow, getCurrentAccount } from "@/lib/auth";
import { isPlanId } from "@/lib/billing";
import { createDodoCheckout, dodoConfig, dodoOpenTo } from "@/lib/dodo";
import { getDb } from "@/lib/db";
import { track } from "@/lib/events";
import { payments, users } from "@/lib/schema";
import { getSessionUserId } from "@/lib/session";

// Starts a Plus purchase through Dodo: returns the hosted checkout address.
// The plan is validated here and the product and price come from the server's
// own configuration, never from the browser.
export async function POST(request: Request) {
  const refused = crossSiteRejection(request);
  if (refused) return refused;
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const cfg = dodoConfig();
  if (!cfg) return NextResponse.json({ error: "Payments are not set up yet." }, { status: 503 });
  if (!dodoOpenTo(cfg, userId)) return NextResponse.json({ error: "Payments are not open yet." }, { status: 403 });

  const body = await request.json().catch(() => null);
  const plan = body?.plan;
  if (!isPlanId(plan)) return NextResponse.json({ error: "Choose a plan." }, { status: 400 });

  const [recent] = await getDb()
    .select({ n: count() })
    .from(payments)
    .where(and(eq(payments.userId, userId), gte(payments.createdAt, new Date(Date.now() - 3_600_000))));
  if ((recent?.n ?? 0) >= 10) {
    return NextResponse.json({ error: "Too many payment attempts. Please try again in an hour." }, { status: 429 });
  }

  const current = await getCurrentAccount();
  if (!current?.account) return NextResponse.json({ error: "Set up your practice account first." }, { status: 403 });
  await ensureUserRow(userId);
  const [user] = await getDb().select({ email: users.email, name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.email) return NextResponse.json({ error: "Add an email to your account before paying." }, { status: 400 });
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin).replace(/\/+$/, "");
  try {
    const out = await createDodoCheckout(cfg, userId, plan, { email: user.email, name: user.name ?? "", returnUrl: `${appUrl}/plus` });
    await track("checkout_started", { plan, mode: cfg.mode, provider: "dodo" });
    return NextResponse.json({ checkoutUrl: out.checkoutUrl, mode: cfg.mode });
  } catch (err) {
    console.error("dodo checkout failed", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Could not start the payment. Please try again." }, { status: 502 });
  }
}
