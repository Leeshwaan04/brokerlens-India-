import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { confirmDodoPayment, dodoConfig, verifyDodoWebhook } from "@/lib/dodo";
import { getDb } from "@/lib/db";
import { track } from "@/lib/events";
import { webhookEvents } from "@/lib/schema";

const ID = /^[A-Za-z0-9_-]{6,64}$/;

// Dodo calls this for payment events (dashboard: Developer, Webhooks, URL
// /api/webhooks/dodo, events payment.succeeded and payment.failed, with
// DODO_PAYMENTS_WEBHOOK_KEY). It grants Plus if the buyer never came back to
// the site. The signature covers the exact raw body, so read it as text, and
// only the payment id is taken from the body: everything else is read back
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
  if (!ok) return NextResponse.json({ error: "Bad signature" }, { status: 400 });

  const db = getDb();
  const dedupeId = eventId ? `dodo:${eventId}` : null;
  if (dedupeId) {
    const [seen] = await db.select({ id: webhookEvents.id }).from(webhookEvents).where(eq(webhookEvents.id, dedupeId)).limit(1);
    if (seen) return NextResponse.json({ ok: true, duplicate: true });
  }

  let event: { type?: string; data?: { payment_id?: string } };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Bad body" }, { status: 400 });
  }
  const paymentId = event.data?.payment_id;
  try {
    if (event.type === "payment.succeeded" && typeof paymentId === "string" && ID.test(paymentId)) {
      const result = await confirmDodoPayment(cfg, paymentId, {});
      if (result.ok && !result.alreadyGranted) await track("payment_succeeded", { mode: cfg.mode, provider: "dodo", via: "webhook" });
    } else if (event.type === "payment.failed") {
      await track("payment_failed", { reason: "declined", mode: cfg.mode, provider: "dodo" });
    }
  } catch (err) {
    console.error("dodo webhook processing failed", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Processing failed; retry" }, { status: 500 });
  }
  if (dedupeId) await db.insert(webhookEvents).values({ id: dedupeId, source: "dodo" }).onConflictDoNothing();
  return NextResponse.json({ ok: true });
}
