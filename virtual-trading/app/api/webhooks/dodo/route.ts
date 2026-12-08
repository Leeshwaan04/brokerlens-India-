import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { confirmDodoPayment, dodoConfig, handleDodoDispute, handleDodoRefund, verifyDodoWebhook } from "@/lib/dodo";
import { getDb } from "@/lib/db";
import { track } from "@/lib/events";
import { webhookEvents } from "@/lib/schema";

const ID = /^[A-Za-z0-9_-]{6,64}$/;

// Dodo calls this for payment, refund and dispute events (dashboard:
// Developer, Webhooks, URL /api/webhooks/dodo, events payment.succeeded,
// payment.failed, refund.succeeded and every dispute.* event, signed with
// DODO_PAYMENTS_WEBHOOK_KEY). It grants Plus if the buyer never came back to
// the site, and takes a pass's days back when its money is refunded or lost
// to a chargeback. The signature covers the exact raw body, so read it as
// text, and only ids are taken from the body: everything else is read back
// from Dodo's API.
export async function POST(request: Request) {
  const cfg = dodoConfig();
  if (!cfg?.webhookSecret) return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });

  const raw = await request.text();
  const eventId = request.headers.get("webhook-id");
  const ok = await verifyDodoWebhook(
    raw,
    { id: eventId, timestamp: request.headers.get("webhook-timestamp"), signature: request.headers.get("webhook-signature") },
    cfg.webhookSecret,
  );
  if (!ok) {
    // Logged (never the secret or body) so a wrong DODO_PAYMENTS_WEBHOOK_KEY shows in the worker log.
    console.error("dodo webhook signature check failed", { hasId: !!eventId, mode: cfg.mode });
    return NextResponse.json({ error: "Bad signature" }, { status: 400 });
  }

  const db = getDb();
  const dedupeId = eventId ? `dodo:${eventId}` : null;
  if (dedupeId) {
    const [seen] = await db.select({ id: webhookEvents.id }).from(webhookEvents).where(eq(webhookEvents.id, dedupeId)).limit(1);
    if (seen) return NextResponse.json({ ok: true, duplicate: true });
  }

  let event: { type?: string; data?: { payment_id?: string; refund_id?: string; dispute_id?: string } };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Bad body" }, { status: 400 });
  }
  const { payment_id: paymentId, refund_id: refundId, dispute_id: disputeId } = event.data ?? {};
  const type = event.type ?? "";
  try {
    if (type === "payment.succeeded" && typeof paymentId === "string" && ID.test(paymentId)) {
      const result = await confirmDodoPayment(cfg, paymentId, { via: "webhook" });
      // The event says succeeded but the API does not agree yet: answer an
      // error so Dodo sends it again, rather than acknowledging and forgetting.
      if (!result.ok && result.reason === "not_paid") throw new Error("payment not settled yet; retry");
      if (result.ok && !result.alreadyGranted) await track("payment_succeeded", { mode: cfg.mode, provider: "dodo", via: "webhook" });
    } else if (type === "payment.failed") {
      await track("payment_failed", { reason: "declined", mode: cfg.mode, provider: "dodo" });
    } else if (type === "refund.succeeded" && typeof refundId === "string" && ID.test(refundId)) {
      await handleDodoRefund(cfg, refundId);
    } else if (type.startsWith("dispute.") && typeof disputeId === "string" && ID.test(disputeId)) {
      await handleDodoDispute(cfg, disputeId, type);
    }
  } catch (err) {
    console.error("dodo webhook processing failed", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Processing failed; retry" }, { status: 500 });
  }
  if (dedupeId) await db.insert(webhookEvents).values({ id: dedupeId, source: "dodo" }).onConflictDoNothing();
  return NextResponse.json({ ok: true });
}
