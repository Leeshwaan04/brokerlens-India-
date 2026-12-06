import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { getCurrentAccount } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getValuedHoldings, largestWeight, totalHoldingsValue, totalUnrealizedPnl } from "@/lib/portfolio";
import { closesWithChange } from "@/lib/prices";
import { orders, stockUniverse, watchlistItems } from "@/lib/schema";
import { inr, shortDate, signedInr, signedPct, pnlTone } from "@/lib/format";
import { EXIT_REASON_LABEL, orderTermsLabel } from "@/lib/fills";
import { DIVERSIFIED_MAX_WEIGHT } from "@/lib/readiness";
import { PendingOrders } from "@/components/PendingOrders";
import { buttonClass, Card, CardTitle, cx, Notice, PageHeader, Pill, Stat } from "@/components/ui";

export const metadata: Metadata = { title: "Holdings" };

export default async function PortfolioPage() {
  const current = await getCurrentAccount();
  if (!current) redirect("/sign-in");
  if (!current.account) redirect("/onboarding/broker");

  const db = getDb();
  const [holdings, openRows, recentMisRows, watchRows] = await Promise.all([
    getValuedHoldings(current.account.id),
    db
      .select({ order: orders, name: stockUniverse.name })
      .from(orders)
      .innerJoin(stockUniverse, eq(orders.symbol, stockUniverse.symbol))
      .where(and(eq(orders.accountId, current.account.id), eq(orders.status, "PENDING")))
      .orderBy(desc(orders.requestedAt)),
    db
      .select({ order: orders, name: stockUniverse.name })
      .from(orders)
      .innerJoin(stockUniverse, eq(orders.symbol, stockUniverse.symbol))
      .where(and(eq(orders.accountId, current.account.id), eq(orders.product, "MIS"), eq(orders.status, "FILLED")))
      .orderBy(desc(orders.filledAt))
      .limit(5),
    db
      .select({ symbol: watchlistItems.symbol, name: stockUniverse.name })
      .from(watchlistItems)
      .innerJoin(stockUniverse, eq(watchlistItems.symbol, stockUniverse.symbol))
      .where(eq(watchlistItems.accountId, current.account.id))
      .orderBy(asc(watchlistItems.addedAt)),
  ]);

  const watchCloses = watchRows.length > 0 ? await closesWithChange(watchRows.map((w) => w.symbol)) : new Map();
  const value = totalHoldingsValue(holdings);
  const costBasis = holdings.reduce((s, h) => s + h.avgCost * h.qty, 0);
  const unrealized = totalUnrealizedPnl(holdings);
  const unrealizedPct = costBasis > 0 ? (unrealized / costBasis) * 100 : 0;
  const top = holdings[0];
  const topWeight = largestWeight(holdings);
  const asOf = holdings.find((h) => h.lastCloseDate)?.lastCloseDate;

  const activeSection = (openRows.length > 0 || recentMisRows.length > 0) && (
    <div className="mt-6 flex flex-col gap-4">
      {openRows.length > 0 && (
        <Card>
          <CardTitle action={<Link prefetch={false} href="/orders" className="text-sm text-accent-ink hover:underline">Manage in Orders</Link>}>
            Active &amp; pending orders ({openRows.length})
          </CardTitle>
          <PendingOrders
            orders={openRows.map((r) => ({
              id: r.order.id,
              symbol: r.order.symbol,
              name: r.name,
              side: r.order.side,
              qty: r.order.qty,
              targetTradeDate: r.order.targetTradeDate,
              orderType: r.order.orderType,
              limitPrice: r.order.limitPrice,
              triggerPrice: r.order.triggerPrice,
              validity: r.order.validity,
              beforeOpen: r.order.beforeOpen,
              expiresOn: r.order.expiresOn,
              product: r.order.product,
              stopLossPrice: r.order.stopLossPrice,
              targetPrice: r.order.targetPrice,
            }))}
          />
        </Card>
      )}

      {recentMisRows.length > 0 && (
        <Card>
          <CardTitle action={<Link prefetch={false} href="/orders" className="text-sm text-accent-ink hover:underline">Full ledger</Link>}>
            Recent intraday (MIS) trades
          </CardTitle>
          <div className="divide-y divide-line">
            {recentMisRows.map(({ order: o, name }) => {
              const net = o.netAmount ? Number(o.netAmount) : null;
              return (
                <div key={o.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link prefetch={false} href={`/trade?symbol=${o.symbol}`} className="font-semibold text-ink hover:text-accent-ink">
                        {o.symbol}
                      </Link>
                      <Pill tone={o.side === "BUY" ? "up" : "down"}>{o.side === "BUY" ? "Buy MIS" : "Short MIS"}</Pill>
                    </div>
                    <div className="truncate text-xs text-muted">
                      {name} · {o.qty} shares · {orderTermsLabel(o)}
                    </div>
                    {o.fillPrice && (
                      <div className="num text-xs text-muted">
                        Entry {inr(Number(o.fillPrice))}
                        {o.exitPrice ? ` / Exit ${inr(Number(o.exitPrice))}` : ""}
                        {o.exitReason ? ` (${EXIT_REASON_LABEL[o.exitReason].toLowerCase()})` : ""}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className={cx("num text-sm font-semibold", net !== null ? pnlTone(net) : "text-muted")}>
                      {net !== null ? signedInr(net) : "-"}
                    </div>
                    <div className="text-[11px] text-muted">{shortDate(o.targetTradeDate)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );

  const watchlistSection = watchRows.length > 0 && (
    <Card className="mt-6">
      <CardTitle action={<Link prefetch={false} href="/trade" className="text-sm text-accent-ink hover:underline">Open Trade</Link>}>
        Watchlist ({watchRows.length})
      </CardTitle>
      <div className="divide-y divide-line">
        {watchRows.map((w) => {
          const c = watchCloses.get(w.symbol);
          const pctChange = c && c.prevClose ? ((c.close - c.prevClose) / c.prevClose) * 100 : null;
          return (
            <div key={w.symbol} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <div className="font-semibold text-ink">{w.symbol}</div>
                <div className="truncate text-xs text-muted">{w.name}</div>
              </div>
              <div className="flex items-center gap-3">
                {c && (
                  <div className="text-right">
                    <div className="num text-sm font-medium text-ink">{inr(c.close)}</div>
                    {pctChange !== null && <div className={cx("num text-xs", pnlTone(pctChange))}>{signedPct(pctChange)}</div>}
                  </div>
                )}
                <Link prefetch={false} href={`/trade?symbol=${w.symbol}`} className={buttonClass("secondary", "sm")}>
                  Trade
                </Link>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );

  if (holdings.length === 0) {
    return (
      <>
        <PageHeader title="Holdings" />
        <Card className="text-center">
          <p className="text-muted">You do not hold any stocks yet. Filled buy orders appear here.</p>
          <Link prefetch={false} href="/trade" className={cx(buttonClass("primary"), "mt-4")}>
            Place a buy order
          </Link>
        </Card>
        {activeSection}
        {watchlistSection}
      </>
    );
  }

  return (
    <>
      <PageHeader title="Holdings" subtitle={asOf ? `Valued at the ${shortDate(asOf)} NSE close` : undefined} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Current value" value={inr(value)} />
        <Stat label="Cost (with charges)" value={inr(costBasis)} />
        <Stat label="Unrealized P&L" value={signedInr(unrealized)} tone={pnlTone(unrealized)} sub={<span className={pnlTone(unrealizedPct)}>{signedPct(unrealizedPct)}</span>} />
        <Stat label="Stocks" value={holdings.length} />
      </div>

      {topWeight !== null && topWeight > DIVERSIFIED_MAX_WEIGHT && top && (
        <div className="mt-4">
          <Notice tone="warn">
            {top.symbol} is {Math.round(topWeight * 100)}% of what you have invested. With that much in one company, its
            results move your whole portfolio. This is an observation about concentration, not a recommendation.
          </Notice>
        </div>
      )}

      <div className="mt-6 md:overflow-x-auto md:rounded-xl md:border md:border-line">
        <table className="block w-full text-sm md:table md:min-w-[760px]">
          <thead className="hidden bg-sub text-left text-xs uppercase tracking-wide text-muted md:table-header-group">
            <tr>
              <th className="px-4 py-3 font-medium">Stock</th>
              <th className="px-4 py-3 text-right font-medium">Qty</th>
              <th className="px-4 py-3 text-right font-medium">Avg. cost</th>
              <th className="px-4 py-3 text-right font-medium">Last close</th>
              <th className="px-4 py-3 text-right font-medium">Value</th>
              <th className="px-4 py-3 font-medium">Weight</th>
              <th className="px-4 py-3 text-right font-medium">Unrealized P&amp;L</th>
              <th className="px-4 py-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="flex flex-col gap-3 md:table-row-group md:divide-y md:divide-line md:bg-raised">
            {holdings.map((h) => {
              const weight = value > 0 ? h.marketValue / value : 0;
              const pct = h.unrealizedPnl !== null && h.avgCost > 0 ? (h.unrealizedPnl / (h.avgCost * h.qty)) * 100 : null;
              return (
                <tr key={h.symbol} className="grid grid-cols-3 gap-x-3 gap-y-2.5 rounded-xl border border-line bg-raised p-4 md:table-row md:rounded-none md:border-0 md:p-0">
                  <td className="col-span-2 min-w-0 md:table-cell md:px-4 md:py-3">
                    <div className="font-medium text-ink">{h.symbol}</div>
                    <div className="truncate text-xs text-muted md:max-w-[220px]">{h.name}</div>
                  </td>
                  <td className="num text-right text-ink md:table-cell md:px-4 md:py-3">
                    <span className="block text-[11px] text-muted md:hidden">Qty</span>
                    {h.qty}
                  </td>
                  <td className="num text-ink md:table-cell md:px-4 md:py-3 md:text-right">
                    <span className="block text-[11px] text-muted md:hidden">Avg. cost</span>
                    {inr(h.avgCost)}
                  </td>
                  <td className="num text-ink md:table-cell md:px-4 md:py-3 md:text-right">
                    <span className="block text-[11px] text-muted md:hidden">Last close</span>
                    {h.lastClose !== null ? inr(h.lastClose) : "-"}
                  </td>
                  <td className="num text-right font-medium text-ink md:table-cell md:px-4 md:py-3">
                    <span className="block text-[11px] font-normal text-muted md:hidden">Value</span>
                    {inr(h.marketValue)}
                  </td>
                  <td className="col-span-3 md:table-cell md:px-4 md:py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sub md:w-20 md:flex-initial">
                        <div className={cx("h-full rounded-full", weight > DIVERSIFIED_MAX_WEIGHT ? "bg-warn" : "bg-accent")} style={{ width: `${Math.round(weight * 100)}%` }} />
                      </div>
                      <span className="num text-xs text-muted">{Math.round(weight * 100)}%</span>
                    </div>
                  </td>
                  <td className={cx("num col-span-3 flex items-baseline justify-between md:table-cell md:px-4 md:py-3 md:text-right", pnlTone(h.unrealizedPnl))}>
                    <span className="text-xs text-muted md:hidden">Unrealized P&amp;L</span>
                    <span>
                      {h.unrealizedPnl !== null ? signedInr(h.unrealizedPnl) : "-"}
                      {pct !== null && <span className="ml-1.5 text-xs md:ml-0 md:block">{signedPct(pct)}</span>}
                    </span>
                  </td>
                  <td className="col-span-3 md:table-cell md:px-4 md:py-3">
                    <div className="flex justify-end gap-2">
                      <Link prefetch={false} href={`/trade?symbol=${h.symbol}`} className={cx(buttonClass("secondary", "sm"), "flex-1 md:flex-initial")}>
                        Buy more
                      </Link>
                      <Link prefetch={false} href={`/trade?symbol=${h.symbol}&side=SELL`} className={cx(buttonClass("danger", "sm"), "flex-1 md:flex-initial")}>
                        Sell
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted">
        Average cost includes the buy-side charges you paid, so unrealized P&amp;L already reflects what the trades cost you.
      </p>

      {activeSection}
      {watchlistSection}
    </>
  );
}
