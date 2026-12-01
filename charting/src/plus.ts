// The indicators that come with BrokerLens Plus, as a part of the studio:
// their definitions and settings, how each is drawn, and the "More
// indicators" panel. The studio only offers them when its host says so
// (StudioOptions.plus); brokerlens.in does not, so its charts are unchanged.
import { istDate } from "./core/time";
import { isIntraday, type Bar, type Timeframe } from "./core/types";
import * as A from "./indicators/advanced";
import type { Series } from "./indicators";
import { alpha, el, fmtNum, fmtVol } from "./ui/dom";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lwc = any;

export type PlusId = "supertrend" | "ichimoku" | "vwap" | "pivots" | "fib" | "macd" | "stoch" | "adx" | "atr" | "obv" | "mfi";
type Params = Record<string, number>;

interface ParamDef {
  key: string;
  label: string;
  def: number;
  min: number;
  max: number;
  step: number;
}

export interface PlusDef {
  id: PlusId;
  name: string;
  about: string;
  place: "overlay" | "levels" | "pane";
  params: ParamDef[];
  minBars(p: Params): number;
  /** A problem with a combination of settings, or null. */
  check?(p: Params): string | null;
}

const int = (key: string, label: string, def: number, min: number, max: number): ParamDef => ({ key, label, def, min, max, step: 1 });

export const PLUS_DEFS: PlusDef[] = [
  {
    id: "supertrend", name: "Supertrend", place: "overlay",
    about: "A trailing band that sits below the price in a rise and above it in a fall, and flips when a close crosses it.",
    params: [int("period", "ATR length", 10, 2, 100), { key: "mult", label: "Multiplier", def: 3, min: 0.5, max: 10, step: 0.1 }],
    minBars: (p) => p.period + 1,
  },
  {
    id: "ichimoku", name: "Ichimoku cloud", place: "overlay",
    about: "Conversion and base lines, the leading spans (drawn ahead of today on estimated future dates) and the lagging span.",
    params: [int("conversion", "Conversion", 9, 2, 100), int("base", "Base", 26, 2, 200), int("spanB", "Leading span B", 52, 2, 300), int("displacement", "Displacement", 26, 1, 100)],
    minBars: (p) => Math.max(p.conversion, p.base, p.spanB),
  },
  {
    id: "vwap", name: "VWAP (rolling)", place: "overlay",
    about: "The volume-weighted average price over the last N bars, worked out from each day's high, low, close and volume. It is not the intraday VWAP a terminal shows during the session.",
    params: [int("period", "Bars", 20, 2, 250)],
    minBars: (p) => p.period,
  },
  {
    id: "pivots", name: "Pivot points", place: "levels",
    about: "Classic pivot, support and resistance levels from the previous month's high, low and close (the previous year's on weekly and monthly charts).",
    params: [],
    minBars: () => 2,
  },
  {
    id: "fib", name: "Fibonacci retracement", place: "levels",
    about: "Retracement levels between the highest high and the lowest low of the time range on screen.",
    params: [],
    minBars: () => 2,
  },
  {
    id: "macd", name: "MACD", place: "pane",
    about: "The gap between a fast and a slow moving average, its signal line, and the difference between the two as bars.",
    params: [int("fast", "Fast", 12, 2, 100), int("slow", "Slow", 26, 3, 200), int("signal", "Signal", 9, 2, 100)],
    minBars: (p) => p.slow + p.signal - 1,
    check: (p) => (p.fast < p.slow ? null : "Fast must be shorter than slow."),
  },
  {
    id: "stoch", name: "Stochastic", place: "pane",
    about: "Where the close sits within the high-low range of the last N bars, from 0 to 100, with its average as %D.",
    params: [int("period", "%K length", 14, 2, 100), int("smoothK", "%K smoothing", 3, 1, 20), int("smoothD", "%D smoothing", 3, 1, 20)],
    minBars: (p) => p.period + p.smoothK + p.smoothD - 2,
  },
  {
    id: "adx", name: "ADX and DMI", place: "pane",
    about: "Trend strength from 0 to 100 (ADX), with +DI and -DI showing which way the trend runs.",
    params: [int("period", "Length", 14, 2, 100)],
    minBars: (p) => 2 * p.period,
  },
  {
    id: "atr", name: "ATR", place: "pane",
    about: "Average true range: how far the price typically moves in one bar, in rupees.",
    params: [int("period", "Length", 14, 1, 100)],
    minBars: (p) => p.period + 1,
  },
  {
    id: "obv", name: "On-balance volume", place: "pane",
    about: "A running total of volume, added on up days and taken away on down days. Its direction matters, not its level.",
    params: [],
    minBars: () => 2,
  },
  {
    id: "mfi", name: "Money flow index", place: "pane",
    about: "A volume-weighted version of RSI, from 0 to 100.",
    params: [int("period", "Length", 14, 2, 100)],
    minBars: (p) => p.period + 1,
  },
];

const DEF = Object.fromEntries(PLUS_DEFS.map((d) => [d.id, d])) as Record<PlusId, PlusDef>;

export type PlusPrefs = Record<PlusId, { on: boolean; p: Params }>;

const defaults = (d: PlusDef): Params => Object.fromEntries(d.params.map((x) => [x.key, x.def]));

/** Rounds to the setting's step without float noise (2.04 with step 0.1 is 2, not 2.0000000000000004). */
const snap = (v: number, step: number) => {
  const decimals = (String(step).split(".")[1] ?? "").length;
  return Number((Math.round(v / step) * step).toFixed(decimals));
};

/** Saved Plus settings, with anything missing, out of range or contradictory put back to its default. */
export function parsePlusPrefs(raw: unknown): PlusPrefs {
  const src = raw && typeof raw === "object" ? (raw as Record<string, { on?: unknown; p?: Record<string, unknown> }>) : {};
  const out = {} as PlusPrefs;
  for (const d of PLUS_DEFS) {
    const saved = src[d.id] ?? {};
    const p = defaults(d);
    for (const x of d.params) {
      const v = Number(saved.p?.[x.key]);
      if (Number.isFinite(v) && v >= x.min && v <= x.max) p[x.key] = snap(v, x.step);
    }
    out[d.id] = { on: saved.on === true, p: d.check?.(p) ? defaults(d) : p };
  }
  return out;
}

/** Which of a set of settings would be taken, or why not. */
export function validateParam(id: PlusId, current: Params, key: string, value: number): { ok: true; params: Params } | { ok: false; message: string } {
  const d = DEF[id];
  const x = d.params.find((q) => q.key === key);
  if (!x) return { ok: false, message: "Unknown setting." };
  if (!Number.isFinite(value) || value < x.min || value > x.max) return { ok: false, message: `${x.label} must be between ${x.min} and ${x.max}.` };
  const params = { ...current, [key]: snap(value, x.step) };
  const problem = d.check?.(params);
  return problem ? { ok: false, message: problem } : { ok: true, params };
}

/** Times for `n` bars after `last`: weekdays for a daily chart (exchange holidays are not known ahead), weeks, or month starts. */
export function futureTimes(last: Bar, n: number, tf: Timeframe): string[] {
  if (isIntraday(tf) || n <= 0) return [];
  const [y, m, d] = istDate(last.t).split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d));
  const out: string[] = [];
  while (out.length < n) {
    if (tf === "M") cur.setUTCMonth(cur.getUTCMonth() + 1, 1);
    else if (tf === "W") cur.setUTCDate(cur.getUTCDate() + 7);
    else {
      cur.setUTCDate(cur.getUTCDate() + 1);
      const wd = cur.getUTCDay();
      if (wd === 0 || wd === 6) continue;
    }
    out.push(cur.toISOString().slice(0, 10));
  }
  return out;
}

// ------------------------------------------------------------------ drawing

export interface PlusHost {
  chart: Lwc;
  LWC: Lwc;
  bars(): Bar[];
  daily(): Bar[];
  tf(): Timeframe;
  time(i: number): string | number;
  /** The visible price series, which carries price lines. */
  priceSeries(): Lwc;
  /** Index of the first bar in the chosen time range. */
  visibleFrom(): number;
  colors(): { up: string; down: string; accent: string };
}

const PC = {
  blue: "#2563eb", orange: "#f97316", purple: "#7c3aed", teal: "#0f766e", cyan: "#0891b2", pink: "#db2777",
  amber: "#a16207", red: "#b91c1c", slate: "#64748b",
};

interface Instance {
  id: PlusId;
  series: Lwc[];
  hud?(i: number): [string, string] | null;
}

export interface PlusController {
  /** Rebuilds every enabled indicator from the current bars. */
  render(): void;
  /** Redraws the price-line indicators (pivots, Fibonacci) on the current price series. */
  drawLevels(): void;
  clearLevels(): void;
  paneCount(): number;
  /** Extra space to keep right of the last bar (Ichimoku's leading spans). */
  rightPad(): number;
  hud(i: number): [string, string][];
  enabledCount(): number;
}

export function createPlusController(host: PlusHost, prefs: PlusPrefs, active: () => boolean): PlusController {
  const { chart, LWC } = host;
  let instances: Instance[] = [];
  let levelLines: { owner: Lwc; line: Lwc }[] = [];
  let panes = 0;

  const enabled = (id: PlusId) => active() && prefs[id].on && host.bars().length >= DEF[id].minBars(prefs[id].p);

  // A value per bar to line data; null becomes a gap so lines break instead of joining across it.
  const lineData = (values: Series, offset = 0, extra: string[] = []) => {
    const out: { time: string | number; value?: number }[] = [];
    const n = host.bars().length;
    values.forEach((v, i) => {
      const at = i + offset;
      if (at < 0) return;
      const time = at < n ? host.time(at) : extra[at - n];
      if (time === undefined) return;
      out.push(v === null ? { time } : { time, value: v });
    });
    // Leading gaps add nothing and would stretch the scale; drop them.
    const first = out.findIndex((p) => p.value !== undefined);
    return first < 0 ? [] : out.slice(first);
  };

  const line = (pane: number, color: string, title: string, extra: Record<string, unknown> = {}) =>
    chart.addSeries(LWC.LineSeries, { color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, title, crosshairMarkerVisible: false, ...extra }, pane);

  const guide = (s: Lwc, price: number) => s.createPriceLine({ price, color: PC.slate, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" });

  const build = (id: PlusId, pane: number): Instance => {
    const bars = host.bars();
    const p = prefs[id].p;
    const c = host.colors();
    const closes = bars.map((b) => b.c);
    switch (id) {
      case "supertrend": {
        const r = A.supertrend(bars, p.period, p.mult);
        // One line coloured point by point. The renderer joins across gaps and
        // colours each stroke by the point it starts from, so the point just
        // before a flip is made invisible: the band then breaks where the trend
        // changes, as on other terminals, instead of a stroke joining the bands.
        const st = line(0, c.up, "", { lastValueVisible: false, lineWidth: 2 });
        st.setData(
          r.line.flatMap((v, i) => {
            if (v === null) return [];
            const flipsNext = i + 1 < r.up.length && r.up[i + 1] !== null && r.up[i + 1] !== r.up[i];
            return [{ time: host.time(i), value: v, color: flipsNext ? "rgba(0,0,0,0)" : r.up[i] ? c.up : c.down }];
          }),
        );
        return {
          id, series: [st],
          hud: (i) => (r.line[i] == null ? null : ["Supertrend:", `${fmtNum(r.line[i])} (${r.up[i] ? "up" : "down"})`]),
        };
      }
      case "ichimoku": {
        const r = A.ichimoku(bars, p.conversion, p.base, p.spanB, p.displacement);
        const ahead = futureTimes(bars[bars.length - 1], r.shift, host.tf());
        const conv = line(0, PC.blue, "", { lineWidth: 1, lastValueVisible: false });
        const base = line(0, PC.red, "", { lineWidth: 1, lastValueVisible: false });
        const spanA = line(0, alpha(c.up, 0.8), "", { lineWidth: 1, lastValueVisible: false });
        const spanB = line(0, alpha(c.down, 0.8), "", { lineWidth: 1, lastValueVisible: false });
        const lag = line(0, PC.purple, "", { lineWidth: 1, lastValueVisible: false });
        conv.setData(lineData(r.conversion));
        base.setData(lineData(r.base));
        spanA.setData(lineData(r.spanA, 0, ahead));
        spanB.setData(lineData(r.spanB, 0, ahead));
        lag.setData(lineData(r.lagging));
        return {
          id, series: [conv, base, spanA, spanB, lag],
          hud: (i) => (r.conversion[i] == null || r.base[i] == null ? null : ["Ichimoku:", `${fmtNum(r.conversion[i])} / ${fmtNum(r.base[i])}`]),
        };
      }
      case "vwap": {
        const v = A.rollingVwap(bars, p.period);
        const s = line(0, PC.amber, "", { lineWidth: 1.5, lastValueVisible: false });
        s.setData(lineData(v));
        return { id, series: [s], hud: (i) => (v[i] == null ? null : [`VWAP ${p.period}:`, fmtNum(v[i])]) };
      }
      case "macd": {
        const r = A.macd(closes, p.fast, p.slow, p.signal);
        const hist = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
        hist.setData(
          r.hist.flatMap((v, i) => (v === null ? [] : [{ time: host.time(i), value: v, color: alpha(v >= 0 ? c.up : c.down, 0.45) }])),
        );
        const m = line(pane, PC.blue, `MACD ${p.fast},${p.slow},${p.signal}`);
        const sig = line(pane, PC.orange, "Signal", { lineWidth: 1, lastValueVisible: false });
        m.setData(lineData(r.macd));
        sig.setData(lineData(r.signal));
        return {
          id, series: [hist, m, sig],
          hud: (i) => (r.macd[i] == null ? null : ["MACD:", `${fmtNum(r.macd[i])}${r.signal[i] != null ? ` / ${fmtNum(r.signal[i])}` : ""}`]),
        };
      }
      case "stoch": {
        const r = A.stochastic(bars, p.period, p.smoothK, p.smoothD);
        const k = line(pane, PC.blue, `Stoch ${p.period},${p.smoothK},${p.smoothD}`);
        const d = line(pane, PC.orange, "%D", { lineWidth: 1, lastValueVisible: false });
        k.setData(lineData(r.k));
        d.setData(lineData(r.d));
        guide(k, 80);
        guide(k, 20);
        return { id, series: [k, d], hud: (i) => (r.k[i] == null ? null : ["Stoch:", `${(r.k[i] as number).toFixed(1)}${r.d[i] != null ? ` / ${(r.d[i] as number).toFixed(1)}` : ""}`]) };
      }
      case "adx": {
        const r = A.adx(bars, p.period);
        const a = line(pane, PC.purple, `ADX ${p.period}`);
        const plus = line(pane, c.up, "+DI", { lineWidth: 1, lastValueVisible: false });
        const minus = line(pane, c.down, "-DI", { lineWidth: 1, lastValueVisible: false });
        a.setData(lineData(r.adx));
        plus.setData(lineData(r.plusDI));
        minus.setData(lineData(r.minusDI));
        return { id, series: [a, plus, minus], hud: (i) => (r.adx[i] == null ? null : ["ADX:", (r.adx[i] as number).toFixed(1)]) };
      }
      case "atr": {
        const v = A.atr(bars, p.period);
        const s = line(pane, PC.cyan, `ATR ${p.period}`);
        s.setData(lineData(v));
        return { id, series: [s], hud: (i) => (v[i] == null ? null : ["ATR:", fmtNum(v[i])]) };
      }
      case "obv": {
        const v = A.obv(bars);
        const s = line(pane, PC.teal, "OBV", { priceFormat: { type: "volume" } });
        s.setData(lineData(v));
        return { id, series: [s], hud: (i) => ["OBV:", fmtVol(v[i])] };
      }
      case "mfi": {
        const v = A.mfi(bars, p.period);
        const s = line(pane, PC.pink, `MFI ${p.period}`);
        s.setData(lineData(v));
        guide(s, 80);
        guide(s, 20);
        return { id, series: [s], hud: (i) => (v[i] == null ? null : ["MFI:", (v[i] as number).toFixed(1)]) };
      }
      default:
        return { id, series: [] };
    }
  };

  const clearLevels = () => {
    levelLines.forEach(({ owner, line: l }) => {
      try {
        owner.removePriceLine(l);
      } catch {
        /* its series is gone */
      }
    });
    levelLines = [];
  };

  const drawLevels = () => {
    clearLevels();
    const owner = host.priceSeries();
    const c = host.colors();
    const add = (price: number, color: string, title: string, style = 2) =>
      levelLines.push({ owner, line: owner.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }) });
    if (enabled("pivots")) {
      const tf = host.tf();
      const keyOf = isIntraday(tf) ? (b: Bar) => istDate(b.t) : tf === "D" ? (b: Bar) => istDate(b.t).slice(0, 7) : (b: Bar) => istDate(b.t).slice(0, 4);
      const prev = A.previousPeriod(isIntraday(tf) ? host.bars() : host.daily(), keyOf);
      if (prev) {
        const lv = A.classicPivots(prev.h, prev.l, prev.c);
        add(lv.p, c.accent, "P", 0);
        add(lv.r1, c.down, "R1");
        add(lv.r2, c.down, "R2");
        add(lv.r3, c.down, "R3");
        add(lv.s1, c.up, "S1");
        add(lv.s2, c.up, "S2");
        add(lv.s3, c.up, "S3");
      }
    }
    if (enabled("fib")) {
      const r = A.fibRetracement(host.bars(), host.visibleFrom());
      r?.levels.forEach((l) => add(l.price, PC.slate, `${(l.ratio * 100).toFixed(1).replace(/\.0$/, "")}%`, l.ratio === 0 || l.ratio === 1 ? 0 : 2));
    }
  };

  const render = () => {
    instances.forEach((inst) => inst.series.forEach((s) => {
      try {
        chart.removeSeries(s);
      } catch {
        /* already removed */
      }
    }));
    instances = [];
    // Remove the indicator panes; the price pane is always pane 0.
    try {
      while (chart.panes().length > 1) chart.removePane(chart.panes().length - 1);
    } catch {
      /* this renderer has no panes API */
    }
    panes = 0;
    for (const d of PLUS_DEFS) {
      if (d.place === "levels" || !enabled(d.id)) continue;
      const pane = d.place === "pane" ? ++panes : 0;
      instances.push(build(d.id, pane));
    }
    drawLevels();
  };

  return {
    render,
    drawLevels,
    clearLevels,
    paneCount: () => panes,
    rightPad: () => (enabled("ichimoku") ? Math.max(0, prefs.ichimoku.p.displacement - 1) : 0),
    hud: (i) => instances.flatMap((inst) => {
      const h = inst.hud?.(i);
      return h ? [h] : [];
    }),
    enabledCount: () => PLUS_DEFS.filter((d) => prefs[d.id].on).length,
  };
}

// -------------------------------------------------------------------- panel

export interface PanelOptions {
  prefs: PlusPrefs;
  active: boolean;
  upgradeUrl: string;
  bars(): Bar[];
  /** Called after any change, to redraw and save. */
  onChange(): void;
}

/** The "More indicators" chip and its panel. */
export function buildPlusPanel(opts: PanelOptions): { chip: HTMLButtonElement; panel: HTMLElement; refresh(): void } {
  const { prefs } = opts;
  const panel = el("div", "blc-panel");
  panel.id = `blc-plus-${Math.random().toString(36).slice(2, 8)}`;
  panel.hidden = true;
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "More indicators");

  const chip = el("button", "blc-chip blc-more");
  chip.type = "button";
  chip.setAttribute("aria-expanded", "false");
  chip.setAttribute("aria-controls", panel.id);
  const chipLabel = el("span");
  chip.append(chipLabel, el("span", "blc-badge", "Plus"));
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    chip.setAttribute("aria-expanded", String(!panel.hidden));
  });

  if (!opts.active) {
    const note = el("p", "blc-panel-note");
    note.append(
      document.createTextNode("These indicators come with BrokerLens Plus. Everything else on this chart stays free. "),
    );
    const a = el("a", "blc-link", "See what Plus includes");
    a.href = opts.upgradeUrl;
    note.append(a);
    panel.append(note);
  }

  const list = el("div", "blc-plist");
  panel.append(list);
  const rows = new Map<PlusId, { box: HTMLInputElement; params: HTMLElement; why: HTMLElement }>();

  for (const d of PLUS_DEFS) {
    const row = el("div", "blc-pi");
    const label = el("label", "blc-pi-name");
    const box = el("input");
    box.type = "checkbox";
    box.checked = opts.active && prefs[d.id].on;
    box.disabled = !opts.active;
    label.append(box, document.createTextNode(` ${d.name}`));
    const about = el("p", "blc-pi-about", d.about);
    const why = el("p", "blc-pi-about");
    const params = el("div", "blc-pi-params");
    row.append(label, about, why, params);
    list.append(row);
    rows.set(d.id, { box, params, why });

    box.addEventListener("change", () => {
      prefs[d.id].on = box.checked;
      drawParams(d);
      opts.onChange();
      refresh();
    });
  }

  function drawParams(d: PlusDef) {
    const r = rows.get(d.id)!;
    r.params.replaceChildren();
    if (!opts.active || !prefs[d.id].on || d.params.length === 0) return;
    const err = el("p", "blc-pi-err");
    err.setAttribute("role", "alert");
    for (const x of d.params) {
      const wrap = el("label", "blc-pi-field");
      const input = el("input", "blc-input");
      input.type = "number";
      input.min = String(x.min);
      input.max = String(x.max);
      input.step = String(x.step);
      input.value = String(prefs[d.id].p[x.key]);
      input.addEventListener("change", () => {
        const res = validateParam(d.id, prefs[d.id].p, x.key, parseFloat(input.value));
        if (!res.ok) {
          err.textContent = res.message;
          input.setAttribute("aria-invalid", "true");
          return;
        }
        err.textContent = "";
        input.removeAttribute("aria-invalid");
        prefs[d.id].p = res.params;
        input.value = String(res.params[x.key]);
        opts.onChange();
        refresh();
      });
      wrap.append(el("span", undefined, x.label), input);
      r.params.append(wrap);
    }
    const reset = el("button", "blc-chip", "Reset");
    reset.type = "button";
    reset.addEventListener("click", () => {
      prefs[d.id].p = defaults(d);
      drawParams(d);
      opts.onChange();
      refresh();
    });
    r.params.append(reset, err);
  }

  function refresh() {
    const n = opts.active ? PLUS_DEFS.filter((d) => prefs[d.id].on).length : 0;
    chipLabel.textContent = n ? `More indicators (${n})` : "More indicators";
    // aria-expanded already describes this button; the highlight is visual only.
    chip.classList.toggle("blc-on", n > 0);
    const have = opts.bars().length;
    for (const d of PLUS_DEFS) {
      const r = rows.get(d.id)!;
      const need = d.minBars(prefs[d.id].p);
      r.why.textContent = opts.active && prefs[d.id].on && have < need ? `Needs ${need} bars; this timeframe has ${have}.` : "";
      r.why.hidden = !r.why.textContent;
    }
  }

  PLUS_DEFS.forEach(drawParams);
  refresh();
  return { chip, panel, refresh };
}

/** What plus.js hands to the studio (StudioOptions.plus.module). */
export interface PlusModule {
  createPlusController: typeof createPlusController;
  buildPlusPanel: typeof buildPlusPanel;
  parsePlusPrefs: typeof parsePlusPrefs;
}
