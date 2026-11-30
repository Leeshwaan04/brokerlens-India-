// Splits, bonuses and consolidations in the paper app's holdings.
//
// NSE's bhavcopy does NOT print an adjusted previous close on an ex-date
// (checked 27 Nov 2026 on Reliance, Wipro, Bajaj Finance and Tata Steel), so an
// action is recognised from the prices themselves, with the same rule the
// charts use (lib/history/adjust.ts, detectShareAction): a fall of 44% or more
// from the stock's last close whose OPEN snaps to a clean factor (2, 2.5, 3,
// 4, 5 ... 50). Holdings are then multiplied by the factor with the same total
// cost, so a split shows as no loss instead of an 80% one.
//
// The sync runs this day by day only up to the practice market's date, so a
// holding changes when the practice market reaches the ex-date, never on the
// real date 30 days earlier.
//
// Deliberately not applied, only reported to the owner (price_sync_runs,
// status unrecognised_adjustment): a smaller bonus (1:2 looks like a 33% fall)
// and any large fall that is not a clean factor. Those cannot be told apart
// from a real crash by price alone, and a wrong adjustment changes holdings.
//
// Dividends are deliberately not credited: real brokers pay them to the
// investor's bank account, not into the trading balance, and their holdings
// screens show the ex-dividend price drop the same way.

import { and, desc, eq, gte, lt } from "drizzle-orm";
import { getDb } from "./db";
import { detectShareAction, isLargeFall } from "./history/adjust";
import { corporateActionEvents, dailyPrices, holdings, orders } from "./schema";

export interface ShareAdjustment {
  factor: number; // new shares per old share
  ratio: string; // "new:old", e.g. "5:1"
}

// How far back to look for a stock's last close (a stock can sit out a few sessions).
const LOOKBACK_DAYS = 21;

/** New quantity and per-share cost after an adjustment, keeping total cost basis unchanged. */
export function adjustHolding(qty: number, avgCost: number, factor: number): { qty: number; avgCost: number } {
  const newQty = Math.floor(qty * factor);
  if (newQty < 1) return { qty: 0, avgCost: 0 };
  return { qty: newQty, avgCost: (avgCost * qty) / newQty };
}

export interface AppliedAction {
  symbol: string;
  exDate: string;
  ratio: string;
  holdingsAdjusted: number;
  ordersCancelled: number;
}

export interface UnrecognisedAdjustment {
  symbol: string;
  exDate: string;
  /** The stock's last close before the day, and the day's close: a large fall that was not applied. */
  prevClose: number;
  close: number;
}

/**
 * Detects and applies every share action whose ex-date is `day`. Idempotent:
 * an action already recorded in corporate_action_events is never applied
 * twice. Pending orders in the stock targeting the ex-date or later are
 * cancelled, as brokers cancel open orders on an ex-date, because their
 * quantity and price were set before the share count changed.
 */
export async function applyCorporateActionsFor(
  day: string,
): Promise<{ applied: AppliedAction[]; unrecognised: UnrecognisedAdjustment[] }> {
  const db = getDb();
  const applied: AppliedAction[] = [];
  const unrecognised: UnrecognisedAdjustment[] = [];

  const from = new Date(Date.parse(`${day}T00:00:00Z`) - LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [today, previous] = await Promise.all([
    db
      .select({ symbol: dailyPrices.symbol, open: dailyPrices.open, close: dailyPrices.close })
      .from(dailyPrices)
      .where(eq(dailyPrices.tradeDate, day)),
    // Each stock's own last close before the day.
    db
      .selectDistinctOn([dailyPrices.symbol], { symbol: dailyPrices.symbol, close: dailyPrices.close })
      .from(dailyPrices)
      .where(and(lt(dailyPrices.tradeDate, day), gte(dailyPrices.tradeDate, from)))
      .orderBy(dailyPrices.symbol, desc(dailyPrices.tradeDate)),
  ]);
  const prevClose = new Map(previous.map((r) => [r.symbol, Number(r.close)]));

  for (const row of today) {
    const prev = prevClose.get(row.symbol);
    const close = Number(row.close);
    const open = row.open === null ? NaN : Number(row.open);
    if (prev === undefined) continue;
    const factor = detectShareAction(prev, open, close);
    if (!factor) {
      if (isLargeFall(prev, close)) unrecognised.push({ symbol: row.symbol, exDate: day, prevClose: prev, close });
      continue;
    }
    const result = await applyShareAdjustment(row.symbol, day, { factor, ratio: `${factor}:1` });
    if (result) applied.push(result);
  }
  return { applied, unrecognised };
}

async function applyShareAdjustment(symbol: string, exDate: string, adj: ShareAdjustment): Promise<AppliedAction | null> {
  return getDb().transaction(async (tx) => {
    const [event] = await tx
      .insert(corporateActionEvents)
      .values({ symbol, exDate, factor: String(adj.factor), ratio: adj.ratio, holdingsAdjusted: 0, ordersCancelled: 0 })
      .onConflictDoNothing()
      .returning({ id: corporateActionEvents.id });
    if (!event) return null; // already applied by an earlier run

    const held = await tx.select().from(holdings).where(eq(holdings.symbol, symbol)).for("update");
    for (const h of held) {
      const next = adjustHolding(h.qty, Number(h.avgCost), adj.factor);
      if (next.qty === 0) {
        await tx.delete(holdings).where(eq(holdings.id, h.id));
      } else {
        await tx.update(holdings).set({ qty: next.qty, avgCost: String(next.avgCost) }).where(eq(holdings.id, h.id));
      }
    }

    const cancelled = await tx
      .update(orders)
      .set({ status: "CANCELLED", rejectionReason: "corporate_action" })
      .where(and(eq(orders.symbol, symbol), eq(orders.status, "PENDING"), gte(orders.targetTradeDate, exDate)))
      .returning({ id: orders.id });

    await tx
      .update(corporateActionEvents)
      .set({ holdingsAdjusted: held.length, ordersCancelled: cancelled.length })
      .where(eq(corporateActionEvents.id, event.id));

    return { symbol, exDate, ratio: adj.ratio, holdingsAdjusted: held.length, ordersCancelled: cancelled.length };
  });
}
