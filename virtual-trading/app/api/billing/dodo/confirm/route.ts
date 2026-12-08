import { NextResponse } from "next/server";
import { crossSiteRejection } from "@/lib/request-guard";
import { and, eq, gte, inArray, like } from "drizzle-orm";
import { confirmDodoPayment, dodoConfig, DodoApiError } from "@/lib/dodo";
import { getDb } from "@/lib/db";
import { payments } from "@/lib/schema";
import { track } from "@/lib/events";
import { getSessionUserId } from "@/lib/session";

const ID = /^[A-Za-z0-9_-]{6,64}$/;

// The page Dodo sends the buyer back to posts the payment id here. Plus is
// granted only after the server reads the payment back from Dodo and finds it
// succeeded and tied to a checkout this user started.
export async function POST(request: Request) {
  const refused = crossSiteRejection(request);
  if (refused) return refused;
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const cfg = dodoConfig();
  if (!cfg) return NextResponse.json({ error: "Payments are not set up yet." }, { status: 503 });

  const body = await request.json().catch(() => null);
  const paymentId = body?.payment_id;
  if (typeof paymentId !== "string" || !ID.test(paymentId)) {
    return NextResponse.json({ error: "That payment response was incomplete." }, { status: 400 });
  }
  // Only someone who started a Dodo checkout in the last two days has anything
  // to confirm. Checked before asking Dodo, so this endpoint cannot be used to
  // spend the live API key's rate limit or to fill the events table.
  const [recent] = await getDb()
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.userId, userId),
        like(payments.razorpayOrderId, "dodo:%"),
        inArray(payments.status, ["created", "paid"]),
        gte(payments.createdAt, new Date(Date.now() - 2 * 86_400_000)),
      ),
    )
    .limit(1);
  if (!recent) return NextResponse.json({ error: "We could not find a recent checkout of yours to confirm." }, { status: 400 });
  try {
    const result = await confirmDodoPayment(cfg, paymentId, { userId, via: "return" });
    if (!result.ok && result.reason === "duplicate_payment") {
      // Recorded as a payment issue for the owner, who refunds it from Dodo's dashboard.
      return NextResponse.json(
        { error: "This checkout was already paid, so the second payment has been flagged for a refund. If it has not reached you within 7 days, write to letmeknow@brokerlens.in." },
        { status: 409 },
      );
    }
    if (!result.ok && result.reason === "not_paid") {
      // Still processing (UPI can take a moment) or declined: the webhook completes it if it succeeds.
      return NextResponse.json({ pending: true }, { status: 202 });
    }
    if (!result.ok) {
      await track("payment_failed", { reason: result.reason, mode: cfg.mode, provider: "dodo" });
      return NextResponse.json(
        { error: `We could not confirm that payment. If money left your account, write to letmeknow@brokerlens.in with reference ${paymentId} and we will sort it out.` },
        { status: 400 },
      );
    }
    if (!result.alreadyGranted) await track("payment_succeeded", { mode: cfg.mode, provider: "dodo" });
    return NextResponse.json({ ok: true, plusUntil: result.plusUntil.toISOString() });
  } catch (err) {
    if (err instanceof DodoApiError && err.status === 404) {
      return NextResponse.json({ error: "That payment was not found. If money left your account, write to letmeknow@brokerlens.in." }, { status: 400 });
    }
    console.error("dodo confirm failed", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Could not reach the payment provider to confirm. Refresh in a minute; your payment is safe." }, { status: 502 });
  }
}
