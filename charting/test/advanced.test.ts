import { describe, expect, it } from "vitest";
import {
  adx,
  atr,
  classicPivots,
  emaSeries,
  fibRetracement,
  ichimoku,
  macd,
  mfi,
  obv,
  previousPeriod,
  rollingVwap,
  smaSeries,
  stochastic,
  supertrend,
  trueRange,
  wilder,
} from "../src/indicators/advanced";
import { istDate, istMidnight } from "../src/core/time";
import type { Bar } from "../src/core/types";

// Five bars small enough to work every indicator out by hand; the comments
// show the arithmetic each expected value comes from.
const B: Bar[] = [
  { t: 0, o: 9, h: 10, l: 8, c: 9, v: 100 },
  { t: 1, o: 9, h: 11, l: 9, c: 10.5, v: 200 },
  { t: 2, o: 10.5, h: 12, l: 10.5, c: 11, v: 300 },
  { t: 3, o: 11, h: 11.5, l: 9, c: 9.5, v: 400 },
  { t: 4, o: 10, h: 13, l: 10, c: 12.5, v: 500 },
];

const close = (a: (number | null)[], b: (number | null)[]) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => {
    if (b[i] === null) expect(v, `index ${i}`).toBeNull();
    else expect(v, `index ${i}`).toBeCloseTo(b[i] as number, 9);
  });
};

describe("smoothing helpers", () => {
  it("wilder seeds with the plain average, then (prev*(n-1)+x)/n", () => {
    // seed (1+2)/2 = 1.5; (1.5+3)/2 = 2.25; (2.25+4)/2 = 3.125
    close(wilder([null, 1, 2, 3, 4], 2), [null, null, 1.5, 2.25, 3.125]);
  });
  it("emaSeries seeds with the plain average, then k = 2/(n+1)", () => {
    // seed 3; 6*2/3 + 3/3 = 5; 8*2/3 + 5/3 = 7
    close(emaSeries([null, 2, 4, 6, 8], 2), [null, null, 3, 5, 7]);
  });
  it("a gap restarts the seeding instead of blending across it", () => {
    close(wilder([1, 3, null, 5, 7, 9], 2), [null, 2, null, null, 6, 7.5]);
  });
  it("smaSeries is null unless the whole window is defined", () => {
    close(smaSeries([null, 1, 2, 3, null, 5, 6], 2), [null, null, 1.5, 2.5, null, null, 5.5]);
  });
});

describe("macd", () => {
  it("matches a worked example (fast 2, slow 3, signal 2)", () => {
    // EMA2: 10.5, 36.5/3, 108.5/9, 378.5/27.  EMA3: 34/3, 35/3, 80/6.
    const r = macd([10, 11, 13, 12, 15], 2, 3, 2);
    const line = [null, null, 36.5 / 3 - 34 / 3, 108.5 / 9 - 35 / 3, 378.5 / 27 - 80 / 6];
    close(r.macd, line);
    // signal: seed (line2 + line3)/2 = 11/18; then line4*2/3 + (11/18)/3 = 107/162
    close(r.signal, [null, null, null, 11 / 18, 107 / 162]);
    close(r.hist, [null, null, null, (line[3] as number) - 11 / 18, (line[4] as number) - 107 / 162]);
  });
});

describe("true range and ATR", () => {
  it("true range takes the gap from the previous close into account", () => {
    // b4: range 3, |13 - 9.5| = 3.5, |10 - 9.5| = 0.5
    close(trueRange(B), [null, 2, 1.5, 2.5, 3.5]);
  });
  it("ATR starts with the plain average of the first n true ranges", () => {
    // (2 + 1.5 + 2.5)/3 = 2; (2*2 + 3.5)/3 = 2.5
    close(atr(B, 3), [null, null, null, 2, 2.5]);
  });
});

describe("stochastic", () => {
  it("places the close in the high-low range", () => {
    // raw: (11-8)/(12-8) = 75; (9.5-9)/(12-9) = 16.67; (12.5-9)/(13-9) = 87.5
    const fast = stochastic(B, 3, 1, 2);
    close(fast.k, [null, null, 75, 50 / 3, 87.5]);
    close(fast.d, [null, null, null, (75 + 50 / 3) / 2, (50 / 3 + 87.5) / 2]);
    const slow = stochastic(B, 3, 2, 2);
    close(slow.k, [null, null, null, (75 + 50 / 3) / 2, (50 / 3 + 87.5) / 2]);
    close(slow.d, [null, null, null, null, ((75 + 50 / 3) / 2 + (50 / 3 + 87.5) / 2) / 2]);
  });
  it("leaves a bar with no range undefined rather than inventing a value", () => {
    const flat: Bar[] = [0, 1, 2].map((t) => ({ t, o: 5, h: 5, l: 5, c: 5, v: 1 }));
    expect(stochastic(flat, 2, 1, 1).k).toEqual([null, null, null]);
  });
});

describe("adx", () => {
  it("matches a worked example (period 2)", () => {
    // +DM: 1, 1, 0, 1.5   -DM: 0, 0, 1.5, 0   TR: 2, 1.5, 2.5, 3.5
    // smoothed TR 1.75, 2.125, 2.8125; +DM 1, 0.5, 1; -DM 0, 0.75, 0.375
    const r = adx(B, 2);
    close(r.plusDI, [null, null, 100 / 1.75, 50 / 2.125, 100 / 2.8125]);
    close(r.minusDI, [null, null, 0, 75 / 2.125, 37.5 / 2.8125]);
    // DX: 100, 20, 45.45; ADX seeds at index 2n-1 = 3 with (100 + 20)/2
    close(r.adx, [null, null, null, 60, (60 + 100 * (0.625 / 1.375)) / 2]);
  });
});

describe("supertrend", () => {
  it("starts down, tightens the band, and flips up when a close crosses it", () => {
    // ATR(2): 1.75, 2.125, 2.8125. Bar 2: upper 11.25 + 1.75 = 13.
    // Bar 3: upper 10.25 + 2.125 = 12.375 (tighter, so taken). Bar 4: close 12.5 > 12.375, flips up onto
    // the lower band, which held at 9.5 (8.6875 is lower and the previous close did not break it).
    const r = supertrend(B, 2, 1);
    close(r.line, [null, null, 13, 12.375, 9.5]);
    expect(r.up).toEqual([null, null, false, false, true]);
  });
});

describe("ichimoku", () => {
  it("shifts the leading spans forward and the lagging span back by displacement - 1", () => {
    // conversion(2): 9.5, 10.5, 10.5, 11   base(3): 10, 10.5, 11   spanB(4): 10, 11
    const r = ichimoku(B, 2, 3, 4, 2);
    expect(r.shift).toBe(1);
    close(r.conversion, [null, 9.5, 10.5, 10.5, 11]);
    close(r.base, [null, null, 10, 10.5, 11]);
    // spanA = (conversion + base)/2 = 10.25, 10.5, 11, drawn one bar later; one place past the last bar
    close(r.spanA, [null, null, null, 10.25, 10.5, 11]);
    close(r.spanB, [null, null, null, null, 10, 11]);
    close(r.lagging, [10.5, 11, 9.5, 12.5, null]);
  });
});

describe("volume indicators", () => {
  it("on-balance volume adds on up closes and subtracts on down closes", () => {
    expect(obv(B)).toEqual([0, 200, 500, 100, 600]);
  });
  it("money flow index is 100 * positive flow / total flow", () => {
    // typical prices 9, 10.1667, 11.1667, 10, 11.8333; flows tp*v
    const f1 = (30.5 / 3) * 200;
    const f2 = (33.5 / 3) * 300;
    const f3 = 10 * 400;
    const f4 = (35.5 / 3) * 500;
    close(mfi(B, 2), [null, null, (100 * (f1 + f2)) / (f1 + f2), (100 * f2) / (f2 + f3), (100 * f4) / (f3 + f4)]);
  });
  it("rolling VWAP weights the typical price by volume", () => {
    const tp = B.map((b) => (b.h + b.l + b.c) / 3);
    const w = (i: number) => (tp[i - 1] * B[i - 1].v + tp[i] * B[i].v) / (B[i - 1].v + B[i].v);
    close(rollingVwap(B, 2), [null, w(1), w(2), w(3), w(4)]);
    expect(rollingVwap(B.map((b) => ({ ...b, v: 0 })), 2)).toEqual([null, null, null, null, null]);
  });
});

describe("levels", () => {
  it("classic pivots", () => {
    const p = classicPivots(12, 8, 9);
    expect(p.p).toBeCloseTo(29 / 3, 9);
    expect(p.r1).toBeCloseTo((2 * 29) / 3 - 8, 9);
    expect(p.s1).toBeCloseTo((2 * 29) / 3 - 12, 9);
    expect(p.r2).toBeCloseTo(29 / 3 + 4, 9);
    expect(p.s2).toBeCloseTo(29 / 3 - 4, 9);
    expect(p.r3).toBeCloseTo(12 + 2 * (29 / 3 - 8), 9);
    expect(p.s3).toBeCloseTo(8 - 2 * (12 - 29 / 3), 9);
  });
  it("previous period: the complete month before the last bar's month", () => {
    const day = (d: string, h: number, l: number, c: number): Bar => ({ t: istMidnight(d), o: c, h, l, c, v: 1 });
    const bars = [day("2026-09-30", 5, 4, 4.5), day("2026-10-01", 10, 9, 9.5), day("2026-10-15", 12, 7, 8), day("2026-10-30", 11, 8, 10), day("2026-11-02", 20, 19, 19.5)];
    const month = (b: Bar) => istDate(b.t).slice(0, 7);
    expect(previousPeriod(bars, month)).toEqual({ h: 12, l: 7, c: 10, key: "2026-10" });
    // October is the first month on record, so it may be partial: no pivot from it.
    expect(previousPeriod(bars.slice(1), month)).toBeNull();
  });
  it("fibonacci retracement measures down from the high after a rise", () => {
    const r = fibRetracement(B)!;
    // low 8 at bar 0, high 13 at bar 4: a rise
    expect(r.rising).toBe(true);
    expect(r.levels.find((l) => l.ratio === 0.5)!.price).toBeCloseTo(10.5, 9);
    expect(r.levels.find((l) => l.ratio === 0.618)!.price).toBeCloseTo(13 - 5 * 0.618, 9);
    const falling = fibRetracement([...B].reverse().map((b, i) => ({ ...b, t: i })))!;
    expect(falling.rising).toBe(false);
    expect(falling.levels.find((l) => l.ratio === 0.236)!.price).toBeCloseTo(8 + 5 * 0.236, 9);
    expect(fibRetracement(B, 4)).toBeNull();
  });
});

// A long random walk to check the ranges every oscillator promises.
describe("bounds over a long series", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const walk: Bar[] = [];
  let p = 100;
  for (let i = 0; i < 600; i++) {
    const o = p;
    p = Math.max(1, p * (1 + (rnd() - 0.5) * 0.06));
    const h = Math.max(o, p) * (1 + rnd() * 0.02);
    const l = Math.min(o, p) * (1 - rnd() * 0.02);
    walk.push({ t: i, o, h, l, c: p, v: Math.round(1000 + rnd() * 9000) });
  }
  const within = (s: (number | null)[], lo: number, hi: number) => s.forEach((v) => v !== null && expect(v >= lo - 1e-9 && v <= hi + 1e-9).toBe(true));
  it("keeps oscillators between 0 and 100 and every series the input's length", () => {
    const st = stochastic(walk);
    const a = adx(walk);
    [st.k, st.d, a.adx, a.plusDI, a.minusDI, mfi(walk)].forEach((s) => {
      expect(s.length).toBe(walk.length);
      within(s, 0, 100);
    });
    expect(a.adx.findIndex((v) => v !== null)).toBe(27);
    expect(atr(walk).findIndex((v) => v !== null)).toBe(14);
  });
  it("draws the supertrend below the close in an uptrend and above it in a downtrend", () => {
    const s = supertrend(walk);
    s.line.forEach((v, i) => {
      if (v === null) return;
      if (s.up[i]) expect(v).toBeLessThanOrEqual(walk[i].c);
      else expect(v).toBeGreaterThanOrEqual(walk[i].c);
    });
    expect(s.up.filter((u) => u === true).length).toBeGreaterThan(0);
    expect(s.up.filter((u) => u === false).length).toBeGreaterThan(0);
  });
  it("keeps the MACD histogram equal to MACD minus signal", () => {
    const m = macd(walk.map((b) => b.c));
    m.hist.forEach((h, i) => h !== null && expect(h).toBeCloseTo((m.macd[i] as number) - (m.signal[i] as number), 9));
    expect(m.signal.findIndex((v) => v !== null)).toBe(25 + 8);
  });
});
