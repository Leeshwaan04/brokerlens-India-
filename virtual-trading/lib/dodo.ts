// BrokerLens Plus through Dodo Payments (a merchant of record).
//
// Flow: the server records a payment row, creates a Dodo checkout session for
// a product it chose (the browser never names a price or product), and sends
// the browser to Dodo's hosted page; card, UPI and bank details never reach
// BrokerLens. Plus is granted only after the server READS THE PAYMENT BACK
// from Dodo's API and finds it succeeded and tied to a row we created, either
// when the browser returns (/api/billing/dodo/confirm) or from the webhook.
// Webhook bodies are never trusted for amounts or users: only their payment
// id is used, then the API is asked. Granting reuses grantPlus, so a payment
// grants once however many times it is confirmed.
//
// The payments table's razorpay_* columns hold the provider-neutral order and
// payment ids: our order id is `dodo:<payments.id>`, the payment id is Dodo's.
//
// Plain fetch and Web Crypto only, so this runs on Node and on Workers.

import { and, eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { track } from "./events";
import { grantPlus, isPlanId, PLANS, safeEqual, type ConfirmResult, type PlanId } from "./billing";
import { payments, users, webhookEvents } from "./schema";

type Env = Record<string, string | undefined>;

export interface DodoConfig {
  apiKey: string;
  baseUrl: string;
  mode: "test" | "live";
  products: Record<PlanId, string>;
  webhookSecret: string | null;
  /** When set, only these user ids may start a checkout (a trial run before opening to everyone). */
  onlyUserIds: string[] | null;
  /**
   * DODO_CHECKOUT_OFF=true: no new checkouts, while confirming, the webhook
   * and refunds keep working, so payments already made still grant. This is
   * the rollback switch (LAUNCH.md 12a-dodo); removing the key would also
   * strand payments in flight.
   */
  checkoutOff: boolean;
}

const PRODUCT_ID = /^[A-Za-z0-9_-]{4,64}$/;

/** Dodo settings from the environment, or null when payments through Dodo are not configured. */
export function dodoConfig(env: Env = process.env): DodoConfig | null {
  const apiKey = env.DODO_PAYMENTS_API_KEY?.trim();
  const month = env.DODO_PRODUCT_PLUS_MONTH?.trim();
  const year = env.DODO_PRODUCT_PLUS_YEAR?.trim();
  if (!apiKey || !month || !year || !PRODUCT_ID.test(month) || !PRODUCT_ID.test(year)) return null;
  // DODO_MODE (wrangler.jsonc) states the mode; the key's own prefix
  // (dodo_live_ / dodo_test_) must agree with it. Keys from before Dodo added
  // prefixes have none, so for those the declared mode decides, and with
  // neither the key counts as a test key (off on production, see below).
  const declared = env.DODO_MODE?.trim().toLowerCase();
  if (declared && declared !== "live" && declared !== "test") return null;
  const fromPrefix = apiKey.startsWith("dodo_live_") ? "live" : apiKey.startsWith("dodo_test_") ? "test" : null;
  if (declared && fromPrefix && declared !== fromPrefix) return null;
  const mode: "test" | "live" = (declared as "test" | "live" | undefined) ?? fromPrefix ?? "test";
  const only = (env.DODO_ONLY_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // A test key on the production site would let anyone "buy" Plus with test
  // cards. So there it counts as payments off unless it is opted in AND
  // limited to named users (the owner's own trial run).
  if (mode === "test" && env.NODE_ENV === "production" && (env.DODO_ALLOW_TEST_MODE !== "true" || only.length === 0)) return null;
  // Live money needs the webhook: without it a buyer who never comes back to
  // the site is charged and never granted, and refunds are never applied.
  const webhookSecret = env.DODO_PAYMENTS_WEBHOOK_KEY?.trim() || null;
  if (mode === "live" && !webhookSecret) return null;
  return {
    apiKey,
    mode,
    baseUrl: mode === "live" ? "https://live.dodopayments.com" : "https://test.dodopayments.com",
    products: { plus_month: month, plus_year: year },
    webhookSecret,
    onlyUserIds: only.length ? only : null,
    checkoutOff: env.DODO_CHECKOUT_OFF?.trim() === "true",
  };
}

/** Whether this user may start a Dodo checkout under the current configuration. */
export function dodoOpenTo(cfg: DodoConfig, userId: string): boolean {
  return !cfg.onlyUserIds || cfg.onlyUserIds.includes(userId);
}

// ---------------------------------------------------------------------------
// Webhook signatures (Standard Webhooks: HMAC-SHA256 over "id.timestamp.body")

const TOLERANCE_SEC = 5 * 60;

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacBase64(keyBytes: Uint8Array<ArrayBuffer>, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function verifyDodoWebhook(
  rawBody: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > TOLERANCE_SEC) return false;
  let keyBytes: Uint8Array<ArrayBuffer>;
  try {
    keyBytes = secret.startsWith("whsec_") ? base64ToBytes(secret.slice(6)) : new TextEncoder().encode(secret);
  } catch {
    return false;
  }
  const expected = await hmacBase64(keyBytes, `${id}.${timestamp}.${rawBody}`);
  // The header holds one or more space-separated "v1,<base64>" entries; any match passes.
  return signature
    .split(" ")
    .map((part) => part.split(","))
    .some(([version, sig]) => version === "v1" && !!sig && safeEqual(sig, expected));
}

// ---------------------------------------------------------------------------
// API

const DODO_FETCH_TIMEOUT_MS = 8_000;

/** A Dodo API call that answered with an error status (never carries the response body). */
export class DodoApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function dodo<T>(cfg: DodoConfig, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(DODO_FETCH_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  // Never include the response body in the error: it can echo request details.
  if (!res.ok) throw new DodoApiError(`Dodo ${init?.method ?? "GET"} ${path.replace(/[0-9a-z_-]{12,}/gi, ":id")} failed (${res.status})`, res.status);
  return json;
}

interface DodoProduct {
  is_recurring?: boolean;
  price?: { type?: string; price?: number; currency?: string; tax_inclusive?: boolean; pay_what_you_want?: boolean } | null;
}

const PRODUCT_CHECK_MS = 10 * 60_000;
const productChecks = new Map<string, { ok: boolean; at: number }>();

/**
 * Whether the Dodo product for a plan charges exactly what /plus shows: the
 * plan price in INR, tax included, once, with no pay-what-you-want. Read from
 * Dodo and kept for 10 minutes. A wrong product (swapped ids, a price edited
 * in Dodo, tax added on top) stops checkouts and is flagged, instead of
 * charging people something other than the price they saw.
 */
export async function dodoProductMatchesPlan(cfg: DodoConfig, plan: PlanId, now = Date.now()): Promise<boolean> {
  const productId = cfg.products[plan];
  const cached = productChecks.get(`${cfg.mode}:${productId}`);
  if (cached && now - cached.at < PRODUCT_CHECK_MS) return cached.ok;
  const product = await dodo<DodoProduct>(cfg, `/products/${encodeURIComponent(productId)}`);
  const price = product.price ?? {};
  const ok =
    !product.is_recurring &&
    price.type === "one_time_price" &&
    price.price === PLANS[plan].amountPaise &&
    price.currency === "INR" &&
    price.tax_inclusive === true &&
    !price.pay_what_you_want;
  productChecks.set(`${cfg.mode}:${productId}`, { ok, at: now });
  if (!ok) await recordPaymentIssue("product_does_not_match_plan", { mode: cfg.mode, plan });
  return ok;
}

/** Test hook: forget cached product checks. */
export function resetDodoProductChecksForTests(): void {
  productChecks.clear();
}

/** Records a payment row and creates a hosted Dodo checkout for a plan. */
export async function createDodoCheckout(
  cfg: DodoConfig,
  userId: string,
  plan: PlanId,
  opts: { email: string; name: string; returnUrl: string },
): Promise<{ checkoutUrl: string; label: string }> {
  const p = PLANS[plan];
  if (!(await dodoProductMatchesPlan(cfg, plan))) throw new Error("Dodo product does not match the plan");
  const db = getDb();
  const paymentRowId = crypto.randomUUID();
  const [row] = await db
    .insert(payments)
    .values({
      id: paymentRowId,
      userId,
      plan,
      amountPaise: p.amountPaise,
      currency: "INR",
      mode: cfg.mode,
      razorpayOrderId: `dodo:${paymentRowId}`,
    })
    .returning({ id: payments.id });

  const session = await dodo<{ session_id?: string; checkout_url?: string | null }>(cfg, "/checkouts", {
    method: "POST",
    body: {
      product_cart: [{ product_id: cfg.products[plan], quantity: 1 }],
      customer: { email: opts.email, ...(opts.name ? { name: opts.name } : {}) },
      billing_address: { country: "IN" },
      billing_currency: "INR",
      return_url: opts.returnUrl,
      metadata: { order_ref: row.id, plan, product: "brokerlens_plus" },
      // The page must charge exactly the plan we show: no discount box and no
      // currency picker (both are on by default). A payment that still differs
      // is refused at confirmation and reported as an issue.
      feature_flags: { allow_discount_code: false, allow_currency_selection: false },
    },
  }).catch(async (err) => {
    // Never leave a row that looks like a checkout in progress when none started.
    await db.update(payments).set({ status: "failed" }).where(eq(payments.id, row.id));
    throw err;
  });
  if (!session.checkout_url || !session.checkout_url.startsWith("https://")) throw new Error("Dodo returned no checkout url");
  return { checkoutUrl: session.checkout_url, label: p.label };
}

interface DodoPayment {
  payment_id?: string;
  status?: string;
  currency?: string;
  total_amount?: number;
  metadata?: Record<string, unknown> | null;
  product_cart?: { product_id?: string; quantity?: number }[] | null;
  discounts?: unknown[] | null;
  discount_id?: string | null;
  refunds?: { status?: string }[] | null;
  disputes?: unknown[] | null;
}

/**
 * A payment that needs the owner's attention (paid but not granted, a second
 * charge on one checkout, a partial refund, a dispute). Written to the events
 * table, which /admin lists, and to the worker log. Never holds card details,
 * emails or exact amounts.
 */
export async function recordPaymentIssue(
  reason: string,
  details: { mode: string; paymentId?: string; orderRef?: string; plan?: string; via?: string },
): Promise<void> {
  const props = {
    reason,
    provider: "dodo",
    mode: details.mode,
    payment_id: details.paymentId ?? null,
    order_ref: details.orderRef ?? null,
    plan: details.plan ?? null,
    via: details.via ?? null,
  };
  console.error(JSON.stringify({ alert: "payment_issue", ...props }));
  await track("payment_issue", props);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Confirms a payment by reading it back from Dodo and grants Plus once. userId,
 * when given (the browser return), must own the payment row.
 */
export async function confirmDodoPayment(
  cfg: DodoConfig,
  paymentId: string,
  opts: { userId?: string; via?: "return" | "webhook" },
): Promise<ConfirmResult> {
  const payment = await dodo<DodoPayment>(cfg, `/payments/${encodeURIComponent(paymentId)}`);
  const ref = payment.metadata?.order_ref;
  const issue = (reason: string, plan?: string) =>
    recordPaymentIssue(reason, { mode: cfg.mode, paymentId, orderRef: typeof ref === "string" ? ref : undefined, plan, via: opts.via });
  if (typeof ref !== "string" || !UUID.test(ref)) {
    // A succeeded payment we cannot tie to a checkout is money taken with no Plus given.
    if (payment.status === "succeeded" && opts.via === "webhook") await issue("paid_unknown_order");
    return { ok: false, reason: "unknown_order" };
  }
  const [row] = await getDb().select().from(payments).where(eq(payments.id, ref)).limit(1);
  if (!row || !row.razorpayOrderId.startsWith("dodo:") || (opts.userId && row.userId !== opts.userId)) {
    if (payment.status === "succeeded" && opts.via === "webhook") await issue("paid_unknown_order");
    return { ok: false, reason: "unknown_order" };
  }
  // A payment must be a live one for a live row and a test one for a test row.
  if (row.mode !== cfg.mode) {
    await issue("mode_mismatch", row.plan);
    return { ok: false, reason: "mismatch" };
  }
  if (payment.status !== "succeeded") return { ok: false, reason: "not_paid" };
  // Money that has already gone back (a refund, or a chargeback opened) must
  // never be granted, even if the grant comes late: the checkout is closed.
  const moneyBack =
    (payment.refunds ?? []).some((r) => r?.status !== "failed") || (payment.disputes?.length ?? 0) > 0;
  if (moneyBack && row.status === "created") {
    await getDb().update(payments).set({ status: "failed" }).where(and(eq(payments.id, row.id), eq(payments.status, "created")));
    await issue("refunded_or_disputed_before_grant", row.plan);
    return { ok: false, reason: "not_grantable" };
  }
  // The buyer must have paid at least the plan price in INR, for exactly one
  // of the product configured for this plan, with no discount. Products are
  // tax inclusive, so the total should equal the price; more than that is
  // still granted (the buyer paid) but flagged, since they were charged more
  // than /plus showed.
  const expected = isPlanId(row.plan) ? cfg.products[row.plan] : null;
  const cart = payment.product_cart;
  const cartOk = !cart || (cart.length === 1 && cart[0]?.product_id === expected && (cart[0]?.quantity ?? 1) === 1);
  const discounted = (payment.discounts?.length ?? 0) > 0 || !!payment.discount_id;
  if (
    payment.currency !== row.currency ||
    typeof payment.total_amount !== "number" ||
    payment.total_amount < row.amountPaise ||
    !cartOk ||
    discounted
  ) {
    await issue("paid_amount_or_product_mismatch", row.plan);
    return { ok: false, reason: "mismatch" };
  }
  const result =
    row.status === "paid" && row.razorpayPaymentId && row.razorpayPaymentId !== paymentId
      ? ({ ok: false, reason: "duplicate_payment" } as const)
      : await grantPlus(row.razorpayOrderId, paymentId);
  if (!result.ok && result.reason === "duplicate_payment") await issue("second_payment_on_paid_checkout", row.plan);
  if (!result.ok && result.reason === "not_grantable") await issue("paid_on_closed_checkout", row.plan);
  if (result.ok && !result.alreadyGranted && payment.total_amount > row.amountPaise) await issue("charged_more_than_plan_price", row.plan);
  return result;
}

// ---------------------------------------------------------------------------
// Refunds and disputes: the pass's days come off when the money goes back.

interface DodoRefund {
  refund_id?: string;
  payment_id?: string;
  status?: string;
  is_partial?: boolean;
}

interface DodoDispute {
  dispute_id?: string;
  payment_id?: string;
  dispute_status?: string;
}

/**
 * Takes a refunded or charged-back pass's days off the buyer's Plus, once.
 * The ledger row (webhook_events, keyed by the refund or dispute id) and the
 * Plus change commit together, so a retried or duplicate event cannot take
 * the days twice. Never moves Plus earlier than now: other passes and the
 * sign-up trial keep their time.
 */
async function takeBackPass(ledgerId: string, providerPaymentId: string): Promise<"revoked" | "already" | "unknown_payment"> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(payments).where(eq(payments.razorpayPaymentId, providerPaymentId)).limit(1).for("update");
    // A payment's days come off once: a refund and a lost chargeback on the
    // same payment take nothing the second time.
    if (row?.status === "refunded") return "already";
    if (!row?.userId || row.status !== "paid") return "unknown_payment";
    const [first] = await tx.insert(webhookEvents).values({ id: ledgerId, source: "dodo" }).onConflictDoNothing().returning();
    if (!first) return "already";
    const days = isPlanId(row.plan) ? PLANS[row.plan].days : 0;
    await tx
      .update(users)
      .set({ plusUntil: sql`greatest(now(), ${users.plusUntil} - make_interval(days => ${days}))` })
      .where(eq(users.id, row.userId));
    await tx.update(payments).set({ status: "refunded" }).where(eq(payments.id, row.id));
    return "revoked";
  });
}

/**
 * Money went back on a payment that was never granted (the buyer never came
 * back and the webhook missed it, say): close its checkout so a late confirm
 * or a resent payment.succeeded can never grant Plus for it.
 */
async function closeUngrantedCheckout(cfg: DodoConfig, providerPaymentId: string): Promise<boolean> {
  const payment = await dodo<DodoPayment>(cfg, `/payments/${encodeURIComponent(providerPaymentId)}`);
  const ref = payment.metadata?.order_ref;
  if (typeof ref !== "string" || !UUID.test(ref)) return false;
  const closed = await getDb()
    .update(payments)
    .set({ status: "failed" })
    .where(and(eq(payments.id, ref), eq(payments.status, "created")))
    .returning({ id: payments.id });
  return closed.length > 0;
}

/** refund.succeeded: read the refund back from Dodo, then take the pass's days off (full refunds only). */
export async function handleDodoRefund(cfg: DodoConfig, refundId: string): Promise<string> {
  const refund = await dodo<DodoRefund>(cfg, `/refunds/${encodeURIComponent(refundId)}`);
  if (typeof refund.payment_id !== "string") return "ignored";
  // The event says succeeded; if the API does not agree yet, let Dodo retry.
  if (refund.status !== "succeeded") throw new Error("refund not settled yet; retry");
  if (refund.is_partial) {
    // A partial refund is a goodwill gesture the owner chose; Plus stays as it is.
    await recordPaymentIssue("partial_refund", { mode: cfg.mode, paymentId: refund.payment_id, via: "webhook" });
    return "partial";
  }
  const outcome = await takeBackPass(`dodo-refund:${refundId}`, refund.payment_id);
  if (outcome === "revoked") await track("payment_refunded", { provider: "dodo", mode: cfg.mode });
  if (outcome === "unknown_payment") {
    const closed = await closeUngrantedCheckout(cfg, refund.payment_id);
    await recordPaymentIssue(closed ? "refunded_before_grant" : "refund_for_unknown_payment", { mode: cfg.mode, paymentId: refund.payment_id, via: "webhook" });
  }
  return outcome;
}

/** dispute.*: a lost or accepted chargeback takes the pass's days off; an opened one is flagged for the owner. */
export async function handleDodoDispute(cfg: DodoConfig, disputeId: string, eventType?: string): Promise<string> {
  const d = await dodo<DodoDispute>(cfg, `/disputes/${encodeURIComponent(disputeId)}`);
  if (typeof d.payment_id !== "string") return "ignored";
  // A "lost" or "accepted" event the API does not show yet: let Dodo retry.
  const expected = eventType === "dispute.lost" ? "dispute_lost" : eventType === "dispute.accepted" ? "dispute_accepted" : null;
  if (expected && d.dispute_status !== expected) throw new Error("dispute not settled yet; retry");
  if (d.dispute_status === "dispute_lost" || d.dispute_status === "dispute_accepted") {
    const outcome = await takeBackPass(`dodo-dispute:${disputeId}`, d.payment_id);
    if (outcome === "revoked") await track("payment_disputed", { provider: "dodo", mode: cfg.mode, status: d.dispute_status });
    if (outcome === "unknown_payment") {
      const closed = await closeUngrantedCheckout(cfg, d.payment_id);
      await recordPaymentIssue(closed ? "refunded_or_disputed_before_grant" : "dispute_for_unknown_payment", { mode: cfg.mode, paymentId: d.payment_id, via: "webhook" });
    }
    return outcome;
  }
  if (d.dispute_status === "dispute_opened") {
    await recordPaymentIssue("dispute_opened", { mode: cfg.mode, paymentId: d.payment_id, via: "webhook" });
    return "flagged";
  }
  return "ignored";
}
