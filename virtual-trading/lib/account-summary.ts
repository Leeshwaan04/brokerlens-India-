// Everything the dashboard, performance and cost-replay pages show about one
// account, computed once, the same way, from the account's own rows.

import type { OrderType, Product, Validity } from "./fills";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "./db";
import { orders, realizedPnlEvents, stockUniverse, type virtualAccounts } from "./schema";
import { getBrokerById, type BrokerRow } from "./brokers";
import { getValuedHoldings, largestWeight, totalHoldingsValue, totalUnrealizedPnl, type ValuedHolding } from "./portfolio";
import { getReservations } from "./order-engine";
import { deliveryFeesFromRow, intradayFeesFromRow, type DeliveryFees } from "./trade-costs";
import { computeConfidenceScore, MIN_TRADES_FOR_SCORE } from "./scoring";
import { readinessMilestones, readinessProgress, type Milestone } from "./readiness";
import type { ReplayFill, ReplayMisFill } from "./cost-replay";

type AccountRow = typeof virtualAccounts.$inferSelect;

export interface PendingOrderView {
  id: string;
  symbol: string;
  name: string;
  side: "BUY" | "SELL";
  qty: number;
  targetTradeDate: string;
  orderType: OrderType;
  limitPrice: string | null;
  triggerPrice: string | null;
  validity: Validity;
  beforeOpen: boolean;
  expiresOn: string | null;
  product: Product;
  stopLossPrice: string | null;
  targetPrice: string | null;
}

export interface AccountSummary {
  account: AccountRow;
  broker: BrokerRow;
  fees: DeliveryFees;
  holdings: ValuedHolding[];
  cash: number;
  reservedCash: number;
  availableCash: number;
  holdingsValue: number;
  portfolioValue: number;
  startingBalance: number;
  totalReturnPct: number;
  unrealizedPnl: number;
  realizedPnl: number;
  closedTrades: number;
  winRate: number | null;
  chargesPaid: number;
  turnoverTraded: number;
  ordersPlaced: number;
  ordersFilled: number;
  pending: PendingOrderView[];
  fills: ReplayFill[];
  misFills: ReplayMisFill[];
  score: ReturnType<typeof computeConfidenceScore>;
  milestones: Milestone[];
  readiness: ReturnType<typeof readinessProgress>;
}

/** asOf values holdings at the close on or before that date (used for daily snapshots). */
export async function getAccountSummary(account: AccountRow, asOf?: string): Promise<AccountSummary | null> {
  const broker = await getBrokerById(account.brokerId);
  if (!broker) return null;
  const db = getDb();
  const fees = deliveryFeesFromRow(broker);

  const [holdingsList, allOrders, closed, reservations] = await Promise.all([
    getValuedHoldings(account.id, asOf),
    db
      .select({
        id: orders.id,
        symbol: orders.symbol,
        name: stockUniverse.name,
        side: orders.side,
        qty: orders.qty,
        status: orders.status,
        targetTradeDate: orders.targetTradeDate,
        orderType: orders.orderType,
        product: orders.product,
        stopLossPrice: orders.stopLossPrice,
        targetPrice: orders.targetPrice,
        limitPrice: orders.limitPrice,
        triggerPrice: orders.triggerPrice,
        validity: orders.validity,
        beforeOpen: orders.beforeOpen,
        expiresOn: orders.expiresOn,
        fillPrice: orders.fillPrice,
        exitPrice: orders.exitPrice,
        grossAmount: orders.grossAmount,
        totalCharges: orders.totalCharges,
      })
      .from(orders)
      .innerJoin(stockUniverse, eq(orders.symbol, stockUniverse.symbol))
      .where(eq(orders.accountId, account.id))
      .orderBy(desc(orders.requestedAt)),
    db.select({ realizedPnl: realizedPnlEvents.realizedPnl }).from(realizedPnlEvents).where(and(eq(realizedPnlEvents.accountId, account.id))),
    getReservations(account.id, fees, intradayFeesFromRow(broker)),
  ]);

  const cash = Number(account.cashBalance);
  const holdingsValue = totalHoldingsValue(holdingsList);
  const portfolioValue = cash + holdingsValue;
  const startingBalance = Number(account.startingBalance);
  const totalReturnPct = startingBalance > 0 ? ((portfolioValue - startingBalance) / startingBalance) * 100 : 0;

  const filled = allOrders.filter((o) => o.status === "FILLED");
  const closedTrades = closed.length;
  const wins = closed.filter((c) => Number(c.realizedPnl) > 0).length;
  const winRate = closedTrades >= MIN_TRADES_FOR_SCORE ? wins / closedTrades : null;
  const largestHoldingValue = holdingsList.reduce((max, h) => Math.max(max, h.marketValue), 0);

  const score = computeConfidenceScore({ totalReturnPct, numClosedTrades: closedTrades, winRate, largestHoldingValue, portfolioValue });
  const milestones = readinessMilestones({
    ordersPlaced: allOrders.filter((o) => o.status !== "CANCELLED").length,
    ordersFilled: filled.length,
    closedTrades,
    holdingsCount: holdingsList.length,
    largestHoldingWeight: largestWeight(holdingsList),
  });

  return {
    account,
    broker,
    fees,
    holdings: holdingsList,
    cash,
    reservedCash: reservations.reservedCash,
    availableCash: Math.max(0, cash - reservations.reservedCash),
    holdingsValue,
    portfolioValue,
    startingBalance,
    totalReturnPct,
    unrealizedPnl: totalUnrealizedPnl(holdingsList),
    realizedPnl: closed.reduce((s, c) => s + Number(c.realizedPnl), 0),
    closedTrades,
    winRate,
    chargesPaid: filled.reduce((s, o) => s + Number(o.totalCharges ?? 0), 0),
    turnoverTraded: filled.reduce((s, o) => s + Number(o.grossAmount ?? 0), 0),
    ordersPlaced: allOrders.length,
    ordersFilled: filled.length,
    pending: allOrders
      .filter((o) => o.status === "PENDING")
      .map((o) => ({
        id: o.id,
        symbol: o.symbol,
        name: o.name,
        side: o.side,
        qty: o.qty,
        targetTradeDate: o.targetTradeDate,
        orderType: o.orderType,
        limitPrice: o.limitPrice,
        triggerPrice: o.triggerPrice,
        validity: o.validity,
        beforeOpen: o.beforeOpen,
        expiresOn: o.expiresOn,
        product: o.product,
        stopLossPrice: o.stopLossPrice,
        targetPrice: o.targetPrice,
      })),
    // The cost replay compares delivery fee schedules, so it replays delivery fills only.
    fills: filled.filter((o) => o.product === "CNC").map((o) => ({ side: o.side, fillPrice: Number(o.fillPrice), qty: o.qty })),
    misFills: filled
      .filter((o) => o.product === "MIS" && o.fillPrice !== null && o.exitPrice !== null)
      .map((o) => ({
        side: o.side,
        entryPrice: Number(o.fillPrice),
        exitPrice: Number(o.exitPrice),
        qty: o.qty,
      })),
    score,
    milestones,
    readiness: readinessProgress(milestones),
  };
}
