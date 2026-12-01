import { describe, expect, it } from "vitest";
import { cleanLayoutName, cleanLayoutPrefs, layoutNameKey } from "./chart-layouts";

describe("layout names", () => {
  it("trims, joins spaces and keeps names of 1 to 40 characters", () => {
    expect(cleanLayoutName("  Swing   set-up \n")).toBe("Swing set-up");
    expect(cleanLayoutName("x".repeat(40))).toBe("x".repeat(40));
    expect(cleanLayoutName("x".repeat(41))).toBeNull();
    expect(cleanLayoutName("   ")).toBeNull();
    expect(cleanLayoutName(42)).toBeNull();
  });

  it("drops invisible and text-direction characters but keeps the joiners Indic scripts use", () => {
    expect(cleanLayoutName("Sw\u200Bing\u202E")).toBe("Swing");
    expect(cleanLayoutName("\u0000\u0007")).toBeNull();
    expect(cleanLayoutName("\u0915\u094D\u200D\u0937")).toBe("\u0915\u094D\u200D\u0937");
  });

  it("counts characters, not UTF-16 units, as the database does", () => {
    expect(cleanLayoutName("\u{1F4C8}".repeat(40))).toBe("\u{1F4C8}".repeat(40));
    expect(cleanLayoutName("\u{1F4C8}".repeat(41))).toBeNull();
  });

  it("treats names that differ only in case as one layout", () => {
    expect(layoutNameKey("Swing Set-up")).toBe(layoutNameKey("swing set-UP"));
  });
});

describe("layout settings", () => {
  it("keeps a real chart set-up as it is", () => {
    const real = {
      chartType: "line",
      logScale: true,
      magnet: false,
      timeframe: "W",
      indicators: { sma: true, ema20: false, ema: false, bb: false, rsi: true, zones: false, vol: false },
      plus: { macd: { on: true, p: { fast: 8, slow: 21, signal: 9 } }, supertrend: { on: false, p: { period: 10, mult: 3 } } },
    };
    expect(cleanLayoutPrefs(real)).toEqual(real);
  });

  it("drops unknown fields and puts wrong values back to the chart's defaults", () => {
    const p = cleanLayoutPrefs({
      chartType: "<script>",
      logScale: "yes",
      timeframe: "5m",
      indicators: { rsi: 1, vol: "no", evil: true },
      plus: { macd: { on: true, p: { fast: "8", slow: 1e9, signal: 9, Bad: 1 } }, "../x": { on: true }, atr: [] },
      extra: { a: 1 },
    })!;
    expect(p).toEqual({
      chartType: "candles",
      logScale: false,
      magnet: false,
      timeframe: "D",
      indicators: { sma: false, ema20: false, ema: false, bb: false, rsi: false, zones: false, vol: true },
      plus: { macd: { on: true, p: { signal: 9 } } },
    });
  });

  it("refuses something that is not a settings object", () => {
    expect(cleanLayoutPrefs(null)).toBeNull();
    expect(cleanLayoutPrefs("candles")).toBeNull();
    expect(cleanLayoutPrefs([1, 2])).toBeNull();
  });

  it("caps how much is stored", () => {
    const plus: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) plus[`ind${i}`] = { on: true, p: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9 } };
    const p = cleanLayoutPrefs({ plus })!;
    expect(Object.keys(p.plus as object)).toHaveLength(24);
    expect(Object.keys((p.plus as Record<string, { p: object }>).ind0.p)).toHaveLength(8);
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(4096);
  });
});
