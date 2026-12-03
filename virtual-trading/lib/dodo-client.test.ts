import { describe, expect, it } from "vitest";
import { checkoutErrorMessage, isRetryableConfirmStatus } from "./dodo-client";

describe("isRetryableConfirmStatus", () => {
  it("retries network failures, 202 processing, 429 throttle, and 5xx transient responses", () => {
    for (const status of [null, 202, 429, 500, 502, 503, 504]) {
      expect(isRetryableConfirmStatus(status)).toBe(true);
    }
  });

  it("stops retrying on terminal 4xx client errors", () => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      expect(isRetryableConfirmStatus(status)).toBe(false);
    }
  });
});

describe("checkoutErrorMessage", () => {
  it("prefers non-empty server error messages", () => {
    expect(checkoutErrorMessage(400, "Add an email to your account before paying.")).toBe(
      "Add an email to your account before paying.",
    );
    expect(checkoutErrorMessage(502, "Could not start the payment. Please try again.")).toBe(
      "Could not start the payment. Please try again.",
    );
  });

  it("falls back cleanly by response status when body is missing or empty", () => {
    expect(checkoutErrorMessage(null)).toBe("Network error while starting payment. Please try again.");
    expect(checkoutErrorMessage(502, "")).toBe("Payment server is temporarily busy. Please try again in a moment.");
    expect(checkoutErrorMessage(400, null)).toBe("Could not start the payment.");
  });
});
