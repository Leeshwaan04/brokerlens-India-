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

import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { grantPlus, PLANS, safeEqual, type ConfirmResult, type PlanId } from "./billing";
import { payments } from "./schema";

type Env = Record<string, string | undefined>;

export interface DodoConfig {
  apiKey: string;
  baseUrl: string;
  mode: "test" | "live";
  products: Record<PlanId, string>;
  webhookSecret: string | null;
  /** When set, only these user ids may start a checkout (a trial run before opening to everyone). */
  onlyUserIds: string[] | null;
}

const PRODUCT_ID = /^[A-Za-z0-9_-]{4,64}$/;

/** Dodo settings from the environment, or null when payments through Dodo are not configured. */
export function dodoConfig(env: Env = process.env): DodoConfig | null {
  const apiKey = env.DODO_PAYMENTS_API_KEY?.trim();
  const month = env.DODO_PRODUCT_PLUS_MONTH?.trim();
  const year = env.DODO_PRODUCT_PLUS_YEAR?.trim();
  if (!apiKey || !month || !year || !PRODUCT_ID.test(month) || !PRODUCT_ID.test(year)) return null;
  const mode = apiKey.startsWith("dodo_live_") ? "live" : "test";
  const only = (env.DODO_ONLY_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // A test key on the production site would let anyone "buy" Plus with test
  // cards. So there it counts as payments off unless it is opted in AND
  // limited to named users (the owner's own trial run).
  if (mode === "test" && env.NODE_ENV === "production" && (env.DODO_ALLOW_TEST_MODE !== "true" || only.length === 0)) return null;
  return {
    apiKey,
    mode,
    baseUrl: mode === "live" ? "https://live.dodopayments.com" : "https://test.dodopayments.com",
    products: { plus_month: month, plus_year: year },
    webhookSecret: env.DODO_PAYMENTS_WEBHOOK_KEY?.trim() || null,
    onlyUserIds: only.length ? only : null,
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

async function dodo<T>(cfg: DodoConfig, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  // Never include the response body in the error: it can echo request details.
  if (!res.ok) throw new Error(`Dodo ${init?.method ?? "GET"} ${path.replace(/[0-9a-z_-]{12,}/gi, ":id")} failed (${res.status})`);
  return json;
}

/** Records a payment row and creates a hosted Dodo checkout for a plan. */
export async function createDodoCheckout(
  cfg: DodoConfig,
  userId: string,
  plan: PlanId,
  opts: { email: string; name: string; returnUrl: string },
): Promise<{ checkoutUrl: string; label: string }> {
  const p = PLANS[plan];
  const db = getDb();
  const [row] = await db
    .insert(payments)
    .values({
      userId,
      plan,
      amountPaise: p.amountPaise,
      currency: "INR",
      mode: cfg.mode,
      razorpayOrderId: `dodo:pending:${crypto.randomUUID()}`,
    })
    .returning({ id: payments.id });
  const orderId = `dodo:${row.id}`;
  await db.update(payments).set({ razorpayOrderId: orderId }).where(eq(payments.id, row.id));

  const session = await dodo<{ session_id?: string; checkout_url?: string | null }>(cfg, "/checkouts", {
    method: "POST",
    body: {
      product_cart: [{ product_id: cfg.products[plan], quantity: 1 }],
      customer: { email: opts.email, ...(opts.name ? { name: opts.name } : {}) },
      billing_address: { country: "IN" },
      billing_currency: "INR",
      return_url: opts.returnUrl,
      metadata: { order_ref: row.id, plan, product: "brokerlens_plus" },
    },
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
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Confirms a payment by reading it back from Dodo and grants Plus once. userId,
 * when given (the browser return), must own the payment row.
 */
export async function confirmDodoPayment(cfg: DodoConfig, paymentId: string, opts: { userId?: string }): Promise<ConfirmResult> {
  const payment = await dodo<DodoPayment>(cfg, `/payments/${encodeURIComponent(paymentId)}`);
  const ref = payment.metadata?.order_ref;
  if (typeof ref !== "string" || !UUID.test(ref)) return { ok: false, reason: "unknown_order" };
  const [row] = await getDb().select().from(payments).where(eq(payments.id, ref)).limit(1);
  if (!row || !row.razorpayOrderId.startsWith("dodo:") || (opts.userId && row.userId !== opts.userId)) {
    return { ok: false, reason: "unknown_order" };
  }
  // A payment must be a live one for a live row and a test one for a test row.
  if (row.mode !== cfg.mode) return { ok: false, reason: "mismatch" };
  if (payment.status !== "succeeded") return { ok: false, reason: "not_paid" };
  // Dodo is the merchant of record and may add tax to the price, so the total
  // can exceed our plan price but never fall below it.
  if ((payment.currency && payment.currency !== row.currency) || typeof payment.total_amount !== "number" || payment.total_amount < row.amountPaise) {
    return { ok: false, reason: "mismatch" };
  }
  if (row.status === "paid" && row.razorpayPaymentId && row.razorpayPaymentId !== paymentId) {
    return { ok: false, reason: "duplicate_payment" };
  }
  return grantPlus(row.razorpayOrderId, paymentId);
}
