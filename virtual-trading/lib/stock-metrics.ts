// Derived OHLCV statistics from real stored NSE closing bars (price_history),
// bounded by the practice market's date. Zero fabricated valuation ratios.
// Bars are split and bonus adjusted the same way as the chart above the card
// (lib/history/adjust.ts), so a 5:1 split never shows as an 80% fall.
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { getDb } from "./db";
import { adjustForShareActions } from "./history/adjust";
import { priceHistory, priceHistoryDays } from "./schema";

export interface StockPricePoint {
  tradeDate: string;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface StockMetrics {
  yearHigh: number;
  yearLow: number;
  rangePositionPct: number;
  return1M: number | null;
  return3M: number | null;
  return1Y: number | null;
  volatility30D: number | null;
  avgVol20D: number | null;
  barsCount: number;
  /** Dates in the window with a large one-day fall that could not be adjusted (a possible smaller bonus, or a real move). */
  unadjusted?: string[];
}

function pctReturn(current: number, prior: number | undefined): number | null {
  if (prior === undefined || prior <= 0 || current <= 0) return null;
  return ((current - prior) / prior) * 100;
}

/**
 * Pure calculator over descending-by-date bars (bars[0] is latest session).
 * Returns null if fewer than 2 sessions exist.
 */
export function computeStockMetrics(barsDesc: StockPricePoint[], lastClose: number): StockMetrics | null {
  if (barsDesc.length === 0 || lastClose <= 0) return null;
  const yearBars = barsDesc.slice(0, 252);
  let yearHigh = lastClose;
  let yearLow = lastClose;
  for (const b of yearBars) {
    if (b.high > yearHigh) yearHigh = b.high;
    if (b.low > 0 && b.low < yearLow) yearLow = b.low;
  }
  const span = yearHigh - yearLow;
  const rangePositionPct = span > 0 ? Math.min(100, Math.max(0, ((lastClose - yearLow) / span) * 100)) : 50;

  // A month is 21 sessions back; with less history there is no 1M figure.
  const return1M = barsDesc.length >= 22 ? pctReturn(lastClose, barsDesc[21]?.close) : null;
  const return3M = barsDesc.length >= 63 ? pctReturn(lastClose, barsDesc[62]?.close) : null;
  const return1Y = barsDesc.length >= 240 ? pctReturn(lastClose, barsDesc[Math.min(251, barsDesc.length - 1)]?.close) : null;

  // 30-day annualized volatility from daily log returns (252 trading sessions/year).
  let volatility30D: number | null = null;
  const volWindow = barsDesc.slice(0, 31);
  if (volWindow.length >= 15) {
    const logRets: number[] = [];
    for (let i = 0; i < volWindow.length - 1; i++) {
      const curr = volWindow[i].close;
      const prev = volWindow[i + 1].close;
      if (curr > 0 && prev > 0) logRets.push(Math.log(curr / prev));
    }
    if (logRets.length >= 10) {
      const mean = logRets.reduce((s, r) => s + r, 0) / logRets.length;
      const variance = logRets.reduce((s, r) => s + (r - mean) ** 2, 0) / (logRets.length - 1);
      volatility30D = Math.sqrt(variance * 252) * 100;
    }
  }

  const vols = barsDesc
    .slice(0, 20)
    .map((b) => b.volume)
    .filter((v): v is number => v !== null && v > 0);
  const avgVol20D = vols.length >= 5 ? Math.round(vols.reduce((s, v) => s + v, 0) / vols.length) : null;

  return {
    yearHigh,
    yearLow,
    rangePositionPct,
    return1M,
    return3M,
    return1Y,
    volatility30D,
    avgVol20D,
    barsCount: yearBars.length,
  };
}

export async function getStockMetrics(symbol: string, asOfDate: string, lastClose: number): Promise<StockMetrics | null> {
  const db = getDb();
  const rows = await db
    .select({
      tradeDate: priceHistory.tradeDate,
      open: priceHistory.open,
      high: priceHistory.high,
      low: priceHistory.low,
      close: priceHistory.close,
      volume: priceHistory.volume,
    })
    .from(priceHistory)
    .where(and(eq(priceHistory.symbol, symbol), lte(priceHistory.tradeDate, asOfDate)))
    .orderBy(desc(priceHistory.tradeDate))
    .limit(255);
  if (rows.length === 0) return null;
  const ascRows = rows.slice().reverse();
  // Every session in the window, so a gap in this stock's data is not mistaken for a crash.
  const days = await db
    .select({ d: priceHistoryDays.tradeDate })
    .from(priceHistoryDays)
    .where(and(eq(priceHistoryDays.status, "ok"), gte(priceHistoryDays.tradeDate, ascRows[0].tradeDate), lte(priceHistoryDays.tradeDate, asOfDate)))
    .orderBy(asc(priceHistoryDays.tradeDate));
  const adj = adjustForShareActions(
    ascRows.map((r) => ({ date: r.tradeDate, open: r.open / 100, high: r.high / 100, low: r.low / 100, close: r.close / 100, volume: r.volume })),
    days.map((x) => x.d),
  );
  const barsDesc: StockPricePoint[] = adj.bars
    .slice()
    .reverse()
    .map((b) => ({ tradeDate: b.date, high: b.high, low: b.low, close: b.close, volume: b.volume }));
  const metrics = computeStockMetrics(barsDesc, lastClose);
  return metrics ? { ...metrics, unadjusted: adj.unadjusted } : null;
}
