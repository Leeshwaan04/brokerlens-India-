// The confirm flow against the LOCAL database with Dodo's API faked: what is
// granted, what is refused, and that a payment grants exactly once. Skipped
// unless DATABASE_URL is a local database (loaded from .env.local).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";

try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  /* no .env.local: the suite skips */
}
const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const USER = "user_dodo_unit";

describe.skipIf(!local)("confirmDodoPayment (local database, faked Dodo API)", () => {
  const cfg = {
    apiKey: "dodo_test_x",
    baseUrl: "https://test.dodopayments.com",
    mode: "test" as const,
    products: { plus_month: "pdt_month01", plus_year: "pdt_year001" },
    webhookSecret: null,
    onlyUserIds: null,
  };
  let client: pg.Client;
  let createDodoCheckout: typeof import("./dodo").createDodoCheckout;
  let confirmDodoPayment: typeof import("./dodo").confirmDodoPayment;
  let handleDodoRefund: typeof import("./dodo").handleDodoRefund;
  let handleDodoDispute: typeof import("./dodo").handleDodoDispute;
  const startedAt = new Date();
  const rows: string[] = [];

  async function newRow(opts: { plan?: string; amount?: number; user?: string; mode?: string } = {}) {
    const r = await client.query(
      `insert into payments (user_id, plan, amount_paise, currency, mode, razorpay_order_id) values ($1,$2,$3,'INR',$4,$5) returning id`,
      [opts.user ?? USER, opts.plan ?? "plus_month", opts.amount ?? 9900, opts.mode ?? "test", `dodo:pending:${crypto.randomUUID()}`],
    );
    const id = r.rows[0].id as string;
    await client.query(`update payments set razorpay_order_id = $2 where id = $1`, [id, `dodo:${id}`]);
    rows.push(id);
    return id;
  }
  const fake = (payment: Record<string, unknown>) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(payment), { status: 200 }));
  const plusUntil = async () => (await client.query(`select plus_until from users where id = $1`, [USER])).rows[0].plus_until as Date | null;
  // Answers each Dodo API path with its own object (payments, refunds, disputes).
  const fakeApi = (byPath: Record<string, Record<string, unknown>>) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const hit = Object.entries(byPath).find(([path]) => url.includes(path));
      return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response("{}", { status: 404 });
    });
  const issues = async (reason: string) =>
    Number(
      (await client.query(`select count(*) from events where name = 'payment_issue' and props->>'reason' = $1 and created_at >= $2`, [reason, startedAt]))
        .rows[0].count,
    );

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`delete from payments where user_id = $1`, [USER]);
    await client.query(`delete from users where id = $1`, [USER]);
    await client.query(`insert into users (id, email) values ($1, 'dodo-unit@example.test')`, [USER]);
    ({ createDodoCheckout, confirmDodoPayment, handleDodoRefund, handleDodoDispute } = await import("./dodo"));
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await client.query(`delete from events where name in ('payment_issue','payment_refunded','payment_disputed') and created_at >= $1`, [startedAt]);
    await client.query(`delete from webhook_events where id like 'dodo-refund:rf_unit%' or id like 'dodo-dispute:dp_unit%'`);
    await client.query(`delete from payments where user_id = $1`, [USER]);
    await client.query(`delete from users where id = $1`, [USER]);
    await client.end();
  });

  it("grants 30 days for a succeeded payment tied to the user's row, once", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_ok_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    const first = await confirmDodoPayment(cfg, "pay_ok_001", { userId: USER });
    expect(first).toMatchObject({ ok: true, alreadyGranted: false });
    const until = (await plusUntil())!;
    expect(until.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    const again = await confirmDodoPayment(cfg, "pay_ok_001", { userId: USER });
    expect(again).toMatchObject({ ok: true, alreadyGranted: true });
    expect((await plusUntil())!.getTime()).toBe(until.getTime()); // not extended twice
  });

  it("accepts a total above the plan price (tax added by the merchant of record) but not below", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_tax_001", status: "succeeded", currency: "INR", total_amount: 11682, metadata: { order_ref: id } });
    expect(await confirmDodoPayment(cfg, "pay_tax_001", { userId: USER })).toMatchObject({ ok: true });
    const low = await newRow();
    fake({ payment_id: "pay_low_001", status: "succeeded", currency: "INR", total_amount: 5000, metadata: { order_ref: low } });
    expect(await confirmDodoPayment(cfg, "pay_low_001", { userId: USER })).toEqual({ ok: false, reason: "mismatch" });
  });

  it("does not grant for a payment that is not succeeded", async () => {
    const id = await newRow();
    for (const status of ["processing", "failed", "cancelled", "requires_customer_action"]) {
      fake({ payment_id: "pay_np_001", status, currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
      expect(await confirmDodoPayment(cfg, "pay_np_001", { userId: USER })).toEqual({ ok: false, reason: "not_paid" });
    }
  });

  it("refuses another user's payment, a missing or malformed reference, and a wrong-mode row", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_x_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    expect(await confirmDodoPayment(cfg, "pay_x_001", { userId: "someone_else" })).toEqual({ ok: false, reason: "unknown_order" });
    fake({ payment_id: "pay_x_002", status: "succeeded", currency: "INR", total_amount: 9900, metadata: {} });
    expect(await confirmDodoPayment(cfg, "pay_x_002", { userId: USER })).toEqual({ ok: false, reason: "unknown_order" });
    fake({ payment_id: "pay_x_003", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: "not-a-uuid" } });
    expect(await confirmDodoPayment(cfg, "pay_x_003", { userId: USER })).toEqual({ ok: false, reason: "unknown_order" });
    const live = await newRow({ mode: "live" });
    fake({ payment_id: "pay_x_004", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: live } });
    expect(await confirmDodoPayment(cfg, "pay_x_004", { userId: USER })).toEqual({ ok: false, reason: "mismatch" });
  });

  it("refuses a second, different payment for an order already paid", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_dup_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    expect(await confirmDodoPayment(cfg, "pay_dup_001", { userId: USER })).toMatchObject({ ok: true });
    fake({ payment_id: "pay_dup_002", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    expect(await confirmDodoPayment(cfg, "pay_dup_002", { userId: USER })).toEqual({ ok: false, reason: "duplicate_payment" });
  });

  it("refuses and reports a payment for the wrong product, a quantity above 1 or a discount", async () => {
    const before = await issues("paid_amount_or_product_mismatch");
    const a = await newRow();
    fake({ payment_id: "pay_pc_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: a }, product_cart: [{ product_id: "pdt_year001", quantity: 1 }] });
    expect(await confirmDodoPayment(cfg, "pay_pc_001", { userId: USER })).toEqual({ ok: false, reason: "mismatch" });
    const b = await newRow();
    fake({ payment_id: "pay_pc_002", status: "succeeded", currency: "INR", total_amount: 19800, metadata: { order_ref: b }, product_cart: [{ product_id: "pdt_month01", quantity: 2 }] });
    expect(await confirmDodoPayment(cfg, "pay_pc_002", { userId: USER })).toEqual({ ok: false, reason: "mismatch" });
    const c = await newRow();
    fake({ payment_id: "pay_pc_003", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: c }, discounts: [{ discount_id: "dsc_1" }] });
    expect(await confirmDodoPayment(cfg, "pay_pc_003", { userId: USER })).toEqual({ ok: false, reason: "mismatch" });
    expect(await issues("paid_amount_or_product_mismatch")).toBe(before + 3);
    // The right product, once, with no discount, is granted.
    const d = await newRow();
    fake({ payment_id: "pay_pc_004", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: d }, product_cart: [{ product_id: "pdt_month01", quantity: 1 }] });
    expect(await confirmDodoPayment(cfg, "pay_pc_004", { userId: USER })).toMatchObject({ ok: true, alreadyGranted: false });
  });

  it("reports, never hides, a second payment confirmed at the same moment as the first", async () => {
    const id = await newRow();
    const before = await issues("second_payment_on_paid_checkout");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const pid = String(input).split("/payments/")[1];
      return new Response(JSON.stringify({ payment_id: pid, status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } }), { status: 200 });
    });
    const results = await Promise.all([confirmDodoPayment(cfg, "pay_race_001", {}), confirmDodoPayment(cfg, "pay_race_002", {})]);
    expect(results.filter((r) => r.ok).length).toBe(1);
    expect(results.filter((r) => !r.ok && r.reason === "duplicate_payment").length).toBe(1);
    expect(await issues("second_payment_on_paid_checkout")).toBe(before + 1);
  });

  it("takes a fully refunded pass's days back exactly once, never before now", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_rf_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    expect(await confirmDodoPayment(cfg, "pay_rf_001", { userId: USER })).toMatchObject({ ok: true });
    const granted = (await plusUntil())!.getTime();
    fakeApi({ "/refunds/rf_unit_001": { refund_id: "rf_unit_001", payment_id: "pay_rf_001", status: "succeeded", is_partial: false } });
    expect(await handleDodoRefund(cfg, "rf_unit_001")).toBe("revoked");
    const after = (await plusUntil())!.getTime();
    expect(granted - after).toBeGreaterThan(29 * 86_400_000); // 30 days came off
    expect(after).toBeGreaterThanOrEqual(Date.now() - 60_000); // but never earlier than now
    expect(await handleDodoRefund(cfg, "rf_unit_001")).toBe("already"); // a retried event takes nothing more
    expect((await plusUntil())!.getTime()).toBe(after);
  });

  it("leaves Plus alone on a partial or unfinished refund and flags the partial one", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_rf_002", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    await confirmDodoPayment(cfg, "pay_rf_002", { userId: USER });
    const until = (await plusUntil())!.getTime();
    const before = await issues("partial_refund");
    fakeApi({ "/refunds/rf_unit_002": { refund_id: "rf_unit_002", payment_id: "pay_rf_002", status: "succeeded", is_partial: true } });
    expect(await handleDodoRefund(cfg, "rf_unit_002")).toBe("partial");
    fakeApi({ "/refunds/rf_unit_003": { refund_id: "rf_unit_003", payment_id: "pay_rf_002", status: "pending", is_partial: false } });
    expect(await handleDodoRefund(cfg, "rf_unit_003")).toBe("ignored");
    expect((await plusUntil())!.getTime()).toBe(until);
    expect(await issues("partial_refund")).toBe(before + 1);
  });

  it("flags an opened dispute and takes the days back once a chargeback is lost", async () => {
    const id = await newRow();
    fake({ payment_id: "pay_dp_001", status: "succeeded", currency: "INR", total_amount: 9900, metadata: { order_ref: id } });
    await confirmDodoPayment(cfg, "pay_dp_001", { userId: USER });
    const granted = (await plusUntil())!.getTime();
    const before = await issues("dispute_opened");
    fakeApi({ "/disputes/dp_unit_001": { dispute_id: "dp_unit_001", payment_id: "pay_dp_001", dispute_status: "dispute_opened" } });
    expect(await handleDodoDispute(cfg, "dp_unit_001")).toBe("flagged");
    expect(await issues("dispute_opened")).toBe(before + 1);
    expect((await plusUntil())!.getTime()).toBe(granted);
    fakeApi({ "/disputes/dp_unit_001": { dispute_id: "dp_unit_001", payment_id: "pay_dp_001", dispute_status: "dispute_lost" } });
    expect(await handleDodoDispute(cfg, "dp_unit_001")).toBe("revoked");
    expect(granted - (await plusUntil())!.getTime()).toBeGreaterThan(29 * 86_400_000);
    expect(await handleDodoDispute(cfg, "dp_unit_001")).toBe("already");
  });

  it("does not leak the provider's response body in errors", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ secret: "hunter2-body" }), { status: 401 }));
    await expect(confirmDodoPayment(cfg, "pay_err_001", { userId: USER })).rejects.toThrow(/failed \(401\)/);
    await expect(confirmDodoPayment(cfg, "pay_err_001", { userId: USER })).rejects.not.toThrow(/hunter2/);
  });

  it("creates a single payment row with AbortSignal and marks failed on upstream error", async () => {
    const seenSignals: boolean[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      seenSignals.push(init?.signal instanceof AbortSignal);
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        metadata?: { order_ref?: string };
        feature_flags?: { allow_discount_code?: boolean; allow_currency_selection?: boolean };
      };
      expect(body.feature_flags).toEqual({ allow_discount_code: false, allow_currency_selection: false });
      return new Response(JSON.stringify({ session_id: "cs_ok_001", checkout_url: "https://checkout.dodopayments.com/session/cs_ok_001" }), {
        status: 200,
      });
    });

    const out = await createDodoCheckout(cfg, USER, "plus_month", {
      email: "dodo-unit@example.test",
      name: "Dodo Buyer",
      returnUrl: "https://paper.brokerlens.in/plus",
    });
    expect(out.checkoutUrl).toBe("https://checkout.dodopayments.com/session/cs_ok_001");
    expect(seenSignals).toEqual([true]);

    const { rows: okRows } = await client.query(
      `select id, razorpay_order_id, status from payments where user_id = $1 order by created_at desc limit 1`,
      [USER],
    );
    expect(okRows[0].razorpay_order_id).toBe(`dodo:${okRows[0].id}`);
    expect(okRows[0].status).toBe("created");

    fetchSpy.mockImplementationOnce(async (_input, init) => {
      seenSignals.push(init?.signal instanceof AbortSignal);
      return new Response("upstream timeout", { status: 504 });
    });
    await expect(
      createDodoCheckout(cfg, USER, "plus_year", {
        email: "dodo-unit@example.test",
        name: "Dodo Buyer",
        returnUrl: "https://paper.brokerlens.in/plus",
      }),
    ).rejects.toThrow(/failed \(504\)/);
    expect(seenSignals).toEqual([true, true]);

    const { rows: failRows } = await client.query(
      `select id, razorpay_order_id, status from payments where user_id = $1 order by created_at desc limit 1`,
      [USER],
    );
    expect(failRows[0].razorpay_order_id).toBe(`dodo:${failRows[0].id}`);
    expect(failRows[0].status).toBe("failed");
  });
});
