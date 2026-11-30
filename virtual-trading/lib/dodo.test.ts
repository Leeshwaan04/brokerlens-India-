import { describe, it, expect, vi } from "vitest";
import { createHmac } from "node:crypto";

vi.mock("./db", () => ({ getDb: () => ({}) }));
const { dodoConfig, verifyDodoWebhook } = await import("./dodo");

const base = {
  DODO_PAYMENTS_API_KEY: "dodo_test_abc123",
  DODO_PRODUCT_PLUS_MONTH: "pdt_month01",
  DODO_PRODUCT_PLUS_YEAR: "pdt_year001",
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
  it("treats a test key on the production site as payments off unless opted in", () => {
    expect(dodoConfig({ ...base, NODE_ENV: "production" })).toBeNull();
    expect(dodoConfig({ ...base, NODE_ENV: "production", DODO_ALLOW_TEST_MODE: "true" })).not.toBeNull();
    expect(dodoConfig({ ...base, DODO_PAYMENTS_API_KEY: "dodo_live_xyz", NODE_ENV: "production" })).not.toBeNull();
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
