import { describe, it, expect, vi } from "vitest";
import { createHmac } from "node:crypto";

vi.mock("./db", () => ({ getDb: () => ({}) }));
const { dodoConfig, dodoOpenTo, verifyDodoWebhook } = await import("./dodo");

const base = {
  DODO_PAYMENTS_API_KEY: "dodo_test_abc123",
  DODO_PRODUCT_PLUS_MONTH: "pdt_month01",
  DODO_PRODUCT_PLUS_YEAR: "pdt_year001",
  DODO_PAYMENTS_WEBHOOK_KEY: "whsec_dGVzdA==",
};

describe("dodoConfig", () => {
  it("is off until the key and both products are set", () => {
    expect(dodoConfig({})).toBeNull();
    expect(dodoConfig({ ...base, DODO_PRODUCT_PLUS_YEAR: undefined })).toBeNull();
    expect(dodoConfig({ ...base, DODO_PRODUCT_PLUS_MONTH: "bad id with spaces" })).toBeNull();
  });
  it("picks the test or live host from the key prefix", () => {
    expect(dodoConfig(base)).toMatchObject({ mode: "test", baseUrl: "https://test.dodopayments.com" });
    expect(dodoConfig({ ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz" })).toMatchObject({ mode: "live", baseUrl: "https://live.dodopayments.com" });
  });
  it("treats a test key on the production site as off unless opted in AND limited to named users", () => {
    expect(dodoConfig({ ...base, NODE_ENV: "production" })).toBeNull();
    expect(dodoConfig({ ...base, NODE_ENV: "production", DODO_ALLOW_TEST_MODE: "true" })).toBeNull();
    expect(dodoConfig({ ...base, NODE_ENV: "production", DODO_ALLOW_TEST_MODE: "true", DODO_ONLY_USER_IDS: " , " })).toBeNull();
    const trial = dodoConfig({ ...base, NODE_ENV: "production", DODO_ALLOW_TEST_MODE: "true", DODO_ONLY_USER_IDS: "user_owner" });
    expect(trial).not.toBeNull();
    expect(dodoOpenTo(trial!, "user_owner")).toBe(true);
    expect(dodoOpenTo(trial!, "user_someone")).toBe(false);
    expect(dodoConfig({ ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz", NODE_ENV: "production" })).not.toBeNull();
  });
  it("takes the mode from DODO_MODE, which must agree with the key's prefix", () => {
    const live = { ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz", NODE_ENV: "production" };
    expect(dodoConfig({ ...live, DODO_MODE: "live" })).toMatchObject({ mode: "live", baseUrl: "https://live.dodopayments.com" });
    // A test key under DODO_MODE=live (or the reverse) is a mistake: payments stay off.
    expect(dodoConfig({ ...base, DODO_MODE: "live", NODE_ENV: "production" })).toBeNull();
    expect(dodoConfig({ ...live, DODO_MODE: "test" })).toBeNull();
    expect(dodoConfig({ ...live, DODO_MODE: "staging" })).toBeNull();
    // A key from before Dodo added prefixes follows the declared mode; with none it counts as test.
    const legacy = { ...base, DODO_PAYMENTS_API_KEY: "legacykey123" };
    expect(dodoConfig({ ...legacy, DODO_MODE: "live", NODE_ENV: "production" })).toMatchObject({ mode: "live" });
    expect(dodoConfig({ ...legacy, NODE_ENV: "production" })).toBeNull();
  });
  it("keeps live payments off without the webhook key: buyers who never come back would be charged and not granted", () => {
    const live = { ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz", NODE_ENV: "production" };
    expect(dodoConfig(live)).not.toBeNull();
    expect(dodoConfig({ ...live, DODO_PAYMENTS_WEBHOOK_KEY: undefined })).toBeNull();
    expect(dodoConfig({ ...live, DODO_PAYMENTS_WEBHOOK_KEY: "  " })).toBeNull();
  });
  it("has a switch that pauses new checkouts only", () => {
    expect(dodoConfig(base)!.checkoutOff).toBe(false);
    expect(dodoConfig({ ...base, DODO_CHECKOUT_OFF: "true" })!.checkoutOff).toBe(true);
    expect(dodoConfig({ ...base, DODO_CHECKOUT_OFF: "yes" })!.checkoutOff).toBe(false);
  });
  it("is open to everyone unless a user list is set (a live trial run can use one too)", () => {
    const open = dodoConfig({ ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz" })!;
    expect(open.onlyUserIds).toBeNull();
    expect(dodoOpenTo(open, "anyone")).toBe(true);
    const limited = dodoConfig({ ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz", DODO_ONLY_USER_IDS: "user_a,user_b" })!;
    expect(dodoOpenTo(limited, "user_b")).toBe(true);
    expect(dodoOpenTo(limited, "user_c")).toBe(false);
  });
});

describe("verifyDodoWebhook (Standard Webhooks)", () => {
  const keyBytes = Buffer.from("a-test-signing-key-32-bytes-long!");
  const secret = `whsec_${keyBytes.toString("base64")}`;
  const body = '{"type":"payment.succeeded","data":{"payment_id":"pay_123"}}';
  const now = 1_800_000_000;
  const sign = (id: string, ts: number, b: string) => createHmac("sha256", keyBytes).update(`${id}.${ts}.${b}`).digest("base64");

  it("accepts a correctly signed, fresh delivery", async () => {
    const h = { id: "msg_1", timestamp: String(now), signature: `v1,${sign("msg_1", now, body)}` };
    expect(await verifyDodoWebhook(body, h, secret, now)).toBe(true);
  });
  it("accepts any matching entry in a space-separated list", async () => {
    const h = { id: "msg_1", timestamp: String(now), signature: `v1,AAAA v1,${sign("msg_1", now, body)}` };
    expect(await verifyDodoWebhook(body, h, secret, now)).toBe(true);
  });
  it("rejects a changed body, id, timestamp, secret or version", async () => {
    const good = `v1,${sign("msg_1", now, body)}`;
    expect(await verifyDodoWebhook(body + " ", { id: "msg_1", timestamp: String(now), signature: good }, secret, now)).toBe(false);
    expect(await verifyDodoWebhook(body, { id: "msg_2", timestamp: String(now), signature: good }, secret, now)).toBe(false);
    expect(await verifyDodoWebhook(body, { id: "msg_1", timestamp: String(now), signature: good }, `whsec_${Buffer.from("another-key-another-key-another!!").toString("base64")}`, now)).toBe(false);
    expect(await verifyDodoWebhook(body, { id: "msg_1", timestamp: String(now), signature: good.replace("v1", "v2") }, secret, now)).toBe(false);
  });
  it("rejects a stale or future timestamp (replay) and missing headers", async () => {
    const stale = now - 6 * 60;
    expect(await verifyDodoWebhook(body, { id: "msg_1", timestamp: String(stale), signature: `v1,${sign("msg_1", stale, body)}` }, secret, now)).toBe(false);
    const future = now + 6 * 60;
    expect(await verifyDodoWebhook(body, { id: "msg_1", timestamp: String(future), signature: `v1,${sign("msg_1", future, body)}` }, secret, now)).toBe(false);
    expect(await verifyDodoWebhook(body, { id: null, timestamp: String(now), signature: "v1,x" }, secret, now)).toBe(false);
    expect(await verifyDodoWebhook(body, { id: "msg_1", timestamp: "soon", signature: "v1,x" }, secret, now)).toBe(false);
  });
  it("accepts a plain (non whsec_) secret", async () => {
    const h = { id: "m", timestamp: String(now), signature: `v1,${createHmac("sha256", "plain-secret").update(`m.${now}.${body}`).digest("base64")}` };
    expect(await verifyDodoWebhook(body, h, "plain-secret", now)).toBe(true);
  });
});
