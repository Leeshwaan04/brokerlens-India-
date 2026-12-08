import { describe, expect, it } from "vitest";
import { emailHash, normaliseEmail, trialClaimKey } from "./trial";

describe("one trial per mailbox: how addresses are compared", () => {
  it("ignores case, spaces and +tags", () => {
    expect(normaliseEmail("  Priya.Sharma+trial2@Example.COM ")).toBe("priya.sharma@example.com");
    expect(normaliseEmail("priya.sharma@example.com")).toBe("priya.sharma@example.com");
  });

  it("treats Gmail's dots and googlemail.com as the same inbox", () => {
    expect(normaliseEmail("p.r.i.y.a+x@googlemail.com")).toBe("priya@gmail.com");
    expect(normaliseEmail("Priya@gmail.com")).toBe("priya@gmail.com");
    // Other providers keep their dots: they can be different mailboxes.
    expect(normaliseEmail("p.riya@outlook.com")).toBe("p.riya@outlook.com");
  });

  it("ignores a trailing dot on the domain and characters that do not print", () => {
    expect(normaliseEmail("priya@gmail.com.")).toBe("priya@gmail.com");
    expect(normaliseEmail("pri\u200Bya@gmail.com")).toBe("priya@gmail.com");
    expect(normaliseEmail("\uFEFFpriya\u202E@example.com")).toBe("priya@example.com");
    // Local test sign-in uses a dotless domain; it must still work.
    expect(normaliseEmail("user_e2e@localhost")).toBe("user_e2e@localhost");
  });

  it("refuses things that are not an address", () => {
    for (const bad of ["", "   ", "no-at-sign", "@example.com", "priya@", "+tag@example.com", "pri ya@example.com", null, undefined]) {
      expect(normaliseEmail(bad)).toBeNull();
    }
  });
});

describe("the code stored for an address", () => {
  const key = "k".repeat(32);

  it("needs a key of at least 32 characters", () => {
    expect(trialClaimKey({})).toBeNull();
    expect(trialClaimKey({ TRIAL_CLAIM_KEY: "short" })).toBeNull();
    expect(trialClaimKey({ TRIAL_CLAIM_KEY: key })).toBe(key);
  });

  it("is the same for the same address and key, and never contains the address", async () => {
    const a = await emailHash("priya@gmail.com", key);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await emailHash("priya@gmail.com", key)).toBe(a);
    expect(await emailHash("priya2@gmail.com", key)).not.toBe(a);
    expect(await emailHash("priya@gmail.com", "z".repeat(32))).not.toBe(a);
  });

  it("matches a standard HMAC-SHA256, so scripts and tests can compute it the same way", async () => {
    const { createHmac } = await import("node:crypto");
    expect(await emailHash("priya@gmail.com", key)).toBe(createHmac("sha256", key).update("priya@gmail.com").digest("hex"));
  });
});
