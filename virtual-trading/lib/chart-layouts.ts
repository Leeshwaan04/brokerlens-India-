// Plus: chart layouts saved under a name and opened on any device.
//
// A layout is the chart engine's own settings object (charting/src/studio.ts,
// Prefs): chart type, log scale, magnet, the free indicators, the timeframe and
// the Plus indicators with their settings. It arrives from the browser, so it
// is cleaned here to a known shape and size before it is stored; the engine
// cleans it again, against its own lists, when it is applied.

import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { chartLayouts, users } from "./schema";

export const MAX_LAYOUTS = 10;
export const NAME_MAX = 40;
/** Generous: a layout with every Plus indicator on is about 1 KB. */
const PREFS_MAX_BYTES = 4096;

const CHART_TYPES = new Set(["candles", "hollow", "heikin", "bars", "line", "area", "baseline"]);
const TIMEFRAMES = new Set(["D", "W", "M"]);
const FREE_INDICATORS = ["sma", "ema20", "ema", "bb", "rsi", "zones", "vol"] as const;
const KEY = /^[a-z][a-z0-9]{0,15}$/;
// Control characters, zero-width spaces, and text-direction marks and
// overrides. ZWNJ and ZWJ (U+200C, U+200D) stay: Indic scripts need them.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export interface ChartLayout {
  id: string;
  name: string;
  prefs: Record<string, unknown>;
}

/** Trimmed, single-spaced, without invisible characters, 1 to 40 characters; null if nothing usable is left. */
export function cleanLayoutName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  const chars = Array.from(name);
  if (chars.length === 0 || chars.length > NAME_MAX) return null;
  return name;
}

/** The key that makes names unique per person: "Swing" and "swing" are one layout. */
export function layoutNameKey(name: string): string {
  return name.toLocaleLowerCase("en-IN");
}

function cleanPlus(raw: unknown): Record<string, { on: boolean; p: Record<string, number> }> {
  const out: Record<string, { on: boolean; p: Record<string, number> }> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>).slice(0, 24)) {
    if (!KEY.test(id) || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const p: Record<string, number> = {};
    if (e.p && typeof e.p === "object" && !Array.isArray(e.p)) {
      for (const [k, v] of Object.entries(e.p as Record<string, unknown>).slice(0, 8)) {
        if (KEY.test(k) && typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 10_000) p[k] = v;
      }
    }
    out[id] = { on: e.on === true, p };
  }
  return out;
}

/**
 * The chart settings in a known shape, or null when the input is not a
 * settings object at all or is too large. Unknown fields are dropped and
 * wrong values fall back to the chart's defaults.
 */
export function cleanLayoutPrefs(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const ind = r.indicators && typeof r.indicators === "object" && !Array.isArray(r.indicators) ? (r.indicators as Record<string, unknown>) : {};
  const indicators: Record<string, boolean> = {};
  for (const id of FREE_INDICATORS) indicators[id] = id === "vol" ? ind[id] !== false : ind[id] === true;
  const prefs = {
    chartType: typeof r.chartType === "string" && CHART_TYPES.has(r.chartType) ? r.chartType : "candles",
    logScale: r.logScale === true,
    magnet: r.magnet === true,
    timeframe: typeof r.timeframe === "string" && TIMEFRAMES.has(r.timeframe) ? r.timeframe : "D",
    indicators,
    plus: cleanPlus(r.plus),
  };
  return new TextEncoder().encode(JSON.stringify(prefs)).length <= PREFS_MAX_BYTES ? prefs : null;
}

export async function listChartLayouts(userId: string): Promise<ChartLayout[]> {
  return getDb()
    .select({ id: chartLayouts.id, name: chartLayouts.name, prefs: chartLayouts.prefs })
    .from(chartLayouts)
    .where(eq(chartLayouts.userId, userId))
    .orderBy(asc(chartLayouts.nameKey));
}

export type SaveLayoutResult = { ok: true; id: string; replaced: boolean } | { ok: false; reason: "full" | "no_user" };

/**
 * Saves a layout, replacing one with the same name. At most MAX_LAYOUTS per
 * person; replacing never counts against that. The user's row is locked for
 * the duration so two saves at once cannot pass the cap together.
 */
export async function saveChartLayout(userId: string, name: string, prefs: Record<string, unknown>): Promise<SaveLayoutResult> {
  const nameKey = layoutNameKey(name);
  return getDb().transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!user) return { ok: false, reason: "no_user" } as const;
    const [existing] = await tx
      .select({ id: chartLayouts.id })
      .from(chartLayouts)
      .where(and(eq(chartLayouts.userId, userId), eq(chartLayouts.nameKey, nameKey)))
      .limit(1);
    if (existing) {
      await tx.update(chartLayouts).set({ name, prefs, updatedAt: new Date() }).where(eq(chartLayouts.id, existing.id));
      return { ok: true, id: existing.id, replaced: true } as const;
    }
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(chartLayouts).where(eq(chartLayouts.userId, userId));
    if (n >= MAX_LAYOUTS) return { ok: false, reason: "full" } as const;
    const [row] = await tx.insert(chartLayouts).values({ userId, name, nameKey, prefs }).returning({ id: chartLayouts.id });
    return { ok: true, id: row.id, replaced: false } as const;
  });
}

/** Deletes one of the person's own layouts; false if there was no such layout. */
export async function deleteChartLayout(userId: string, id: string): Promise<boolean> {
  const gone = await getDb()
    .delete(chartLayouts)
    .where(and(eq(chartLayouts.id, id), eq(chartLayouts.userId, userId)))
    .returning({ id: chartLayouts.id });
  return gone.length > 0;
}
