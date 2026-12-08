import { describe, expect, it } from "vitest";
import { computeStockMetrics, type StockPricePoint } from "./stock-metrics";

describe("computeStockMetrics", () => {
  it("computes 52W range, multi-period returns, volatility, and average volume accurately", () => {
    // 252 bars descending: price rises steadily from 1000 to 1502 (+2 per step back->front)
    const barsDesc: StockPricePoint[] = Array.from({ length: 252 }, (_, idx) => {
      const close = 1502 - idx * 2;
      return {
        tradeDate: `2026-01-01`,
        high: close + 10,
        low: close - 10,
        close,
        volume: idx < 20 ? 1_000_000 : 500_000,
      };
    });

    const m = computeStockMetrics(barsDesc, 1502);
    expect(m).not.toBeNull();
    expect(m!.yearHigh).toBe(1512);
    expect(m!.yearLow).toBe(990);
    expect(m!.rangePositionPct).toBeCloseTo(((1502 - 990) / (1512 - 990)) * 100, 2);
    expect(m!.return1M).toBeCloseTo(((1502 - 1460) / 1460) * 100, 2);
    expect(m!.return3M).toBeCloseTo(((1502 - 1378) / 1378) * 100, 2);
    expect(m!.return1Y).toBeCloseTo(((1502 - 1000) / 1000) * 100, 2);
    expect(m!.volatility30D).not.toBeNull();
    expect(m!.volatility30D!).toBeGreaterThan(0);
    expect(m!.avgVol20D).toBe(1_000_000);
  });

  it("handles short history gracefully without crashing or inventing 1Y returns", () => {
    const short: StockPricePoint[] = Array.from({ length: 10 }, (_, idx) => ({
      tradeDate: `2026-10-0${idx + 1}`,
      high: 200,
      low: 100,
      close: 150,
      volume: null,
    }));
    const m = computeStockMetrics(short, 150);
    expect(m).not.toBeNull();
    expect(m!.return1M).toBeNull(); // ten sessions are not a month
    expect(m!.return3M).toBeNull();
    expect(m!.return1Y).toBeNull();
    expect(m!.volatility30D).toBeNull();
    expect(m!.avgVol20D).toBeNull();
  });

  it("returns null for empty history or non-positive close", () => {
    expect(computeStockMetrics([], 100)).toBeNull();
    expect(computeStockMetrics([{ tradeDate: "2026-10-01", high: 100, low: 90, close: 95, volume: 10 }], 0)).toBeNull();
  });
});
