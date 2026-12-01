// The indicators offered with BrokerLens Plus. Same conventions as ./index:
// pure functions, each result the same length as its input with null where
// the indicator is not yet defined, full precision. Where platforms differ
// (how an average is seeded, how far the Ichimoku spans are shifted) the
// choice is stated next to the function.
import type { Bar } from "../core/types";
import { ema, type Series } from "./index";

const nulls = (n: number): Series => new Array(n).fill(null);

/**
 * A running average over a series that may contain nulls, seeded with the
 * simple average of the first `period` defined values. A null restarts the
 * seeding, so a gap never blends values across it.
 */
function smooth(values: Series, period: number, step: (prev: number, v: number) => number): Series {
  const out = nulls(values.length);
  if (period < 1) return out;
  let prev: number | null = null;
  let seedSum = 0;
  let seedN = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) {
      prev = null;
      seedSum = 0;
      seedN = 0;
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedN++;
      if (seedN === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
      continue;
    }
    prev = step(prev, v);
    out[i] = prev;
  }
  return out;
}

/** Wilder's smoothing (the RMA): avg = (prev * (period - 1) + value) / period. */
export const wilder = (values: Series, period: number): Series =>
  smooth(values, period, (prev, v) => (prev * (period - 1) + v) / period);

/** Exponential average of a series with leading nulls (for example the MACD line). */
export const emaSeries = (values: Series, period: number): Series => {
  const k = 2 / (period + 1);
  return smooth(values, period, (prev, v) => v * k + prev * (1 - k));
};

/** Simple average of a series that may contain nulls: null unless the whole window is defined. */
export function smaSeries(values: Series, period: number): Series {
  const out = nulls(values.length);
  if (period < 1) return out;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j];
      if (v === null) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (ok) out[i] = sum / period;
  }
  return out;
}

function highest(bars: Bar[], end: number, period: number) {
  let h = -Infinity;
  for (let j = end - period + 1; j <= end; j++) if (bars[j].h > h) h = bars[j].h;
  return h;
}
function lowest(bars: Bar[], end: number, period: number) {
  let l = Infinity;
  for (let j = end - period + 1; j <= end; j++) if (bars[j].l < l) l = bars[j].l;
  return l;
}

// ------------------------------------------------------------------ trend

/** MACD: EMA(fast) minus EMA(slow), its EMA as the signal line, and the gap between them as the histogram. */
export function macd(closes: number[], fast = 12, slow = 26, signal = 9): { macd: Series; signal: Series; hist: Series } {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line: Series = closes.map((_, i) => (f[i] !== null && s[i] !== null ? (f[i] as number) - (s[i] as number) : null));
  const sig = emaSeries(line, signal);
  const hist: Series = line.map((v, i) => (v !== null && sig[i] !== null ? v - (sig[i] as number) : null));
  return { macd: line, signal: sig, hist };
}

/** True range: the largest of today's range and the gaps from yesterday's close. Undefined on the first bar. */
export function trueRange(bars: Bar[]): Series {
  return bars.map((b, i) =>
    i === 0 ? null : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)),
  );
}

/** Average True Range with Wilder's smoothing; the first value is the plain average of the first `period` true ranges (as in TA-Lib). */
export const atr = (bars: Bar[], period = 14): Series => wilder(trueRange(bars), period);

/**
 * Supertrend: a band `mult` ATRs either side of the bar's midpoint that only
 * tightens while the trend holds, and flips when a close crosses it. Starts
 * in a downtrend and follows the band rules TradingView uses.
 */
export function supertrend(bars: Bar[], period = 10, mult = 3): { line: Series; up: (boolean | null)[] } {
  const n = bars.length;
  const a = atr(bars, period);
  const line = nulls(n);
  const up: (boolean | null)[] = new Array(n).fill(null);
  let started = false;
  let isUp = false;
  let fu = 0;
  let fl = 0;
  for (let i = 0; i < n; i++) {
    const v = a[i];
    if (v === null) {
      started = false;
      continue;
    }
    const b = bars[i];
    const mid = (b.h + b.l) / 2;
    const bu = mid + mult * v;
    const bl = mid - mult * v;
    if (!started) {
      fu = bu;
      fl = bl;
      isUp = false;
      started = true;
    } else {
      const prevClose = bars[i - 1].c;
      const nextLower = bl > fl || prevClose < fl ? bl : fl;
      const nextUpper = bu < fu || prevClose > fu ? bu : fu;
      isUp = isUp ? !(b.c < nextLower) : b.c > nextUpper;
      fl = nextLower;
      fu = nextUpper;
    }
    line[i] = isUp ? fl : fu;
    up[i] = isUp;
  }
  return { line, up };
}

/**
 * ADX with +DI and -DI (Wilder). The DIs start at bar `period`, the ADX at
 * bar 2 * period - 1, as in TA-Lib.
 */
export function adx(bars: Bar[], period = 14): { adx: Series; plusDI: Series; minusDI: Series } {
  const n = bars.length;
  const plusDM = nulls(n);
  const minusDM = nulls(n);
  for (let i = 1; i < n; i++) {
    const upMove = bars[i].h - bars[i - 1].h;
    const downMove = bars[i - 1].l - bars[i].l;
    plusDM[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDM[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }
  const tr = wilder(trueRange(bars), period);
  const pdm = wilder(plusDM, period);
  const mdm = wilder(minusDM, period);
  const plusDI = nulls(n);
  const minusDI = nulls(n);
  const dx = nulls(n);
  for (let i = 0; i < n; i++) {
    const t = tr[i];
    if (t === null || t === 0 || pdm[i] === null || mdm[i] === null) continue;
    const p = (100 * (pdm[i] as number)) / t;
    const m = (100 * (mdm[i] as number)) / t;
    plusDI[i] = p;
    minusDI[i] = m;
    dx[i] = p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m);
  }
  return { adx: wilder(dx, period), plusDI, minusDI };
}

/**
 * Ichimoku Kinko Hyo. The leading spans are drawn `displacement - 1` bars
 * ahead and the lagging span `displacement - 1` bars back, the way
 * TradingView and most Indian terminals draw them. `spanA`/`spanB` are
 * indexed by where they are drawn, so they run `shift` places past the last
 * bar; `lagging` is indexed by where it is drawn too.
 */
export function ichimoku(
  bars: Bar[],
  conversion = 9,
  base = 26,
  spanBPeriod = 52,
  displacement = 26,
): { conversion: Series; base: Series; spanA: Series; spanB: Series; lagging: Series; shift: number } {
  const n = bars.length;
  const mid = (p: number) => {
    const out = nulls(n);
    for (let i = p - 1; i < n; i++) out[i] = (highest(bars, i, p) + lowest(bars, i, p)) / 2;
    return out;
  };
  const conv = mid(conversion);
  const kijun = mid(base);
  const b = mid(spanBPeriod);
  const shift = Math.max(0, displacement - 1);
  const spanA = nulls(n + shift);
  const spanB = nulls(n + shift);
  for (let i = 0; i < n; i++) {
    if (conv[i] !== null && kijun[i] !== null) spanA[i + shift] = ((conv[i] as number) + (kijun[i] as number)) / 2;
    spanB[i + shift] = b[i];
  }
  const lagging = nulls(n);
  for (let i = 0; i + shift < n; i++) lagging[i] = bars[i + shift].c;
  return { conversion: conv, base: kijun, spanA, spanB, lagging, shift };
}

/** A volume-weighted average of the typical price (high + low + close) / 3 over the last `period` bars. Null where there was no volume. */
export function rollingVwap(bars: Bar[], period = 20): Series {
  const out = nulls(bars.length);
  for (let i = period - 1; i < bars.length; i++) {
    let pv = 0;
    let vol = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const b = bars[j];
      pv += ((b.h + b.l + b.c) / 3) * b.v;
      vol += b.v;
    }
    if (vol > 0) out[i] = pv / vol;
  }
  return out;
}

// ------------------------------------------------------------- oscillators

/** Stochastic oscillator: %K = where the close sits in the `period`-bar range, smoothed over `smoothK` bars; %D = its `smoothD`-bar average. */
export function stochastic(bars: Bar[], period = 14, smoothK = 3, smoothD = 3): { k: Series; d: Series } {
  const raw = nulls(bars.length);
  for (let i = period - 1; i < bars.length; i++) {
    const hh = highest(bars, i, period);
    const ll = lowest(bars, i, period);
    // No range at all (a suspended stock) has no position within it.
    raw[i] = hh > ll ? (100 * (bars[i].c - ll)) / (hh - ll) : null;
  }
  const k = smoothK > 1 ? smaSeries(raw, smoothK) : raw;
  return { k, d: smaSeries(k, smoothD) };
}

/** On-balance volume: volume added on an up close, subtracted on a down close, starting from zero. */
export function obv(bars: Bar[]): Series {
  let acc = 0;
  return bars.map((b, i) => {
    if (i > 0) {
      if (b.c > bars[i - 1].c) acc += b.v;
      else if (b.c < bars[i - 1].c) acc -= b.v;
    }
    return acc;
  });
}

/** Money Flow Index: a volume-weighted RSI of the typical price. Null when nothing traded in the window. */
export function mfi(bars: Bar[], period = 14): Series {
  const n = bars.length;
  const out = nulls(n);
  const tp = bars.map((b) => (b.h + b.l + b.c) / 3);
  const pos = new Array<number>(n).fill(0);
  const neg = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const flow = tp[i] * bars[i].v;
    if (tp[i] > tp[i - 1]) pos[i] = flow;
    else if (tp[i] < tp[i - 1]) neg[i] = flow;
  }
  for (let i = period; i < n; i++) {
    let p = 0;
    let m = 0;
    for (let j = i - period + 1; j <= i; j++) {
      p += pos[j];
      m += neg[j];
    }
    out[i] = p + m === 0 ? null : (100 * p) / (p + m);
  }
  return out;
}

// ------------------------------------------------------------------ levels

export interface PivotLevels {
  p: number;
  r1: number;
  r2: number;
  r3: number;
  s1: number;
  s2: number;
  s3: number;
}

/** Classic floor-trader pivots from one period's high, low and close. */
export function classicPivots(h: number, l: number, c: number): PivotLevels {
  const p = (h + l + c) / 3;
  return { p, r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l), r3: h + 2 * (p - l), s3: l - 2 * (h - p) };
}

/**
 * The high, low and close of the calendar period before the one holding the
 * last bar, where `keyOf` names a bar's period (for example "2026-11" for a
 * month). Null when that period might be cut short by the start of the data.
 */
export function previousPeriod(bars: Bar[], keyOf: (b: Bar) => string): { h: number; l: number; c: number; key: string } | null {
  let i = bars.length - 1;
  if (i < 0) return null;
  const current = keyOf(bars[i]);
  while (i >= 0 && keyOf(bars[i]) === current) i--;
  if (i < 0) return null;
  const key = keyOf(bars[i]);
  const c = bars[i].c;
  let h = -Infinity;
  let l = Infinity;
  while (i >= 0 && keyOf(bars[i]) === key) {
    h = Math.max(h, bars[i].h);
    l = Math.min(l, bars[i].l);
    i--;
  }
  if (i < 0) return null; // the data starts inside this period, so it may be partial
  return { h, l, c, key };
}

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

/**
 * Fibonacci retracement of the largest move in `bars[from..]`: between its
 * highest high and lowest low. When the low came first (a rise), levels are
 * measured down from the high; when the high came first, up from the low.
 */
export function fibRetracement(bars: Bar[], from = 0): { rising: boolean; high: number; low: number; levels: { ratio: number; price: number }[] } | null {
  const start = Math.max(0, from);
  if (bars.length - start < 2) return null;
  let hi = start;
  let lo = start;
  for (let i = start; i < bars.length; i++) {
    if (bars[i].h > bars[hi].h) hi = i;
    if (bars[i].l < bars[lo].l) lo = i;
  }
  const high = bars[hi].h;
  const low = bars[lo].l;
  if (!(high > low)) return null;
  const rising = lo < hi;
  return {
    rising,
    high,
    low,
    levels: FIB_LEVELS.map((ratio) => ({ ratio, price: rising ? high - (high - low) * ratio : low + (high - low) * ratio })),
  };
}
