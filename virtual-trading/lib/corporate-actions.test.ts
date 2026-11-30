import { describe, it, expect } from "vitest";
import { adjustHolding } from "./corporate-actions";

// The detection rule itself (detectShareAction) is tested in lib/history/adjust.test.ts,
// and applyCorporateActionsFor against the local database in corporate-actions.db.test.ts.

describe("adjustHolding", () => {
  it("multiplies quantity and keeps total cost basis on a split", () => {
    const next = adjustHolding(50, 1369.09, 5);
    expect(next.qty).toBe(250);
    expect(next.qty * next.avgCost).toBeCloseTo(50 * 1369.09, 6);
  });

  it("drops a fractional entitlement but keeps the cost basis on the whole shares", () => {
    const next = adjustHolding(3, 100, 2.5); // 7.5 shares -> 7
    expect(next.qty).toBe(7);
    expect(next.qty * next.avgCost).toBeCloseTo(300, 6);
  });

  it("removes a holding a consolidation leaves below one share", () => {
    expect(adjustHolding(5, 12, 0.1)).toEqual({ qty: 0, avgCost: 0 });
  });
});
