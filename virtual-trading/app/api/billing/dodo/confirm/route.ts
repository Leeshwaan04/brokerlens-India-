import { NextResponse } from "next/server";
import { crossSiteRejection } from "@/lib/request-guard";
import { confirmDodoPayment, dodoConfig } from "@/lib/dodo";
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
  try {
    const result = await confirmDodoPayment(cfg, paymentId, { userId });
    if (!result.ok && result.reason === "duplicate_payment") {
      return NextResponse.json({ error: "This checkout was already paid. The second payment will be refunded." }, { status: 409 });
    }
    if (!result.ok && result.reason === "not_paid") {
      // Still processing (UPI can take a moment) or declined: the webhook completes it if it succeeds.
      return NextResponse.json({ pending: true }, { status: 202 });
    }
    if (!result.ok) {
      await track("payment_failed", { reason: result.reason, mode: cfg.mode, provider: "dodo" });
      return NextResponse.json({ error: "We could not confirm that payment. If money left your account it will be refunded." }, { status: 400 });
    }
    if (!result.alreadyGranted) await track("payment_succeeded", { mode: cfg.mode, provider: "dodo" });
    return NextResponse.json({ ok: true, plusUntil: result.plusUntil.toISOString() });
  } catch (err) {
    console.error("dodo confirm failed", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Could not reach the payment provider to confirm. Refresh in a minute; your payment is safe." }, { status: 502 });
  }
}
