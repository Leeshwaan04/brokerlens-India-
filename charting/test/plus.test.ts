import { describe, expect, it } from "vitest";
import { futureTimes, parsePlusPrefs, PLUS_DEFS, validateParam } from "../src/plus";
import { istMidnight } from "../src/core/time";

describe("Plus settings", () => {
  it("starts with every indicator off and on its default settings", () => {
    const p = parsePlusPrefs(undefined);
    expect(Object.keys(p).sort()).toEqual(PLUS_DEFS.map((d) => d.id).sort());
    expect(Object.values(p).every((x) => x.on === false)).toBe(true);
    expect(p.macd.p).toEqual({ fast: 12, slow: 26, signal: 9 });
    expect(p.supertrend.p).toEqual({ period: 10, mult: 3 });
  });

  it("keeps valid saved settings and puts bad ones back to the default", () => {
    const p = parsePlusPrefs({
      macd: { on: true, p: { fast: 8, slow: 21, signal: "x" } },
      stoch: { on: "yes", p: { period: 9999 } },
      atr: { on: true, p: { period: 7.6 } },
    });
    expect(p.macd).toEqual({ on: true, p: { fast: 8, slow: 21, signal: 9 } });
    expect(p.stoch.on).toBe(false); // only a real true turns it on
    expect(p.stoch.p.period).toBe(14);
    expect(p.atr.p.period).toBe(8);
  });

  it("drops a saved MACD whose fast average is not shorter than its slow one", () => {
    expect(parsePlusPrefs({ macd: { on: true, p: { fast: 30, slow: 26 } } }).macd.p).toEqual({ fast: 12, slow: 26, signal: 9 });
  });

  it("validates one change at a time with a reason people can act on", () => {
    const cur = { fast: 12, slow: 26, signal: 9 };
    expect(validateParam("macd", cur, "fast", 5)).toEqual({ ok: true, params: { fast: 5, slow: 26, signal: 9 } });
    expect(validateParam("macd", cur, "fast", 40)).toEqual({ ok: false, message: "Fast must be shorter than slow." });
    expect(validateParam("macd", cur, "signal", 0)).toEqual({ ok: false, message: "Signal must be between 2 and 100." });
    expect(validateParam("supertrend", { period: 10, mult: 3 }, "mult", 2.04)).toEqual({ ok: true, params: { period: 10, mult: 2 } });
  });
});

describe("future bar times (Ichimoku's leading spans)", () => {
  const bar = (d: string) => ({ t: istMidnight(d), o: 1, h: 1, l: 1, c: 1, v: 1 });
  it("skips weekends on a daily chart", () => {
    // Friday 27 Nov 2026
    expect(futureTimes(bar("2026-11-27"), 3, "D")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });
  it("steps by weeks and by month starts", () => {
    expect(futureTimes(bar("2026-11-23"), 2, "W")).toEqual(["2026-11-30", "2026-12-07"]);
    expect(futureTimes(bar("2026-11-02"), 3, "M")).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
  });
  it("projects nothing on intraday charts", () => {
    expect(futureTimes(bar("2026-11-27"), 3, "5m")).toEqual([]);
  });
});
