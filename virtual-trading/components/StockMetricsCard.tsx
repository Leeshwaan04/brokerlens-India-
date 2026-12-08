import type { StockMetrics } from "@/lib/stock-metrics";
import { inr, pnlTone, shortDate, signedPct } from "@/lib/format";
import { cx, Pill } from "./ui";

export function StockMetricsCard({
  metrics,
  lastClose,
  isin,
  indices,
}: {
  metrics: StockMetrics | null;
  lastClose: number;
  isin: string | null;
  indices: string[];
}) {
  if (!metrics && !isin && indices.length === 0) return null;

  const badgeIndices = indices.filter((x) => /NIFTY\s+(50|NEXT 50|BANK|IT|AUTO|PHARMA|FMCG|FIN|METAL|MIDCAP|500)/i.test(x)).slice(0, 4);

  return (
    <div className="mt-4 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Price stats &amp; history</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {badgeIndices.map((idx) => (
            <Pill key={idx} tone="neutral">
              {idx}
            </Pill>
          ))}
          {isin && <span className="num text-[11px] text-faint">ISIN {isin}</span>}
        </div>
      </div>

      {metrics && (
        <>
          <div className="mt-3 rounded-xl border border-line bg-sub p-3">
            <div className="flex items-center justify-between text-xs text-muted">
              <span>52W Low {inr(metrics.yearLow)}</span>
              <span className="font-medium text-ink">Last close {inr(lastClose)}</span>
              <span>52W High {inr(metrics.yearHigh)}</span>
            </div>
            <div className="relative mt-2 h-2 rounded-full bg-line">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${Math.max(4, Math.min(100, Math.round(metrics.rangePositionPct)))}%` }}
              />
            </div>
          </div>

          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            <div>
              <dt className="text-xs text-muted">1M return</dt>
              <dd className={cx("num font-medium", metrics.return1M !== null ? pnlTone(metrics.return1M) : "text-muted")}>
                {metrics.return1M !== null ? signedPct(metrics.return1M) : "-"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">3M return</dt>
              <dd className={cx("num font-medium", metrics.return3M !== null ? pnlTone(metrics.return3M) : "text-muted")}>
                {metrics.return3M !== null ? signedPct(metrics.return3M) : "-"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">1Y return</dt>
              <dd className={cx("num font-medium", metrics.return1Y !== null ? pnlTone(metrics.return1Y) : "text-muted")}>
                {metrics.return1Y !== null ? signedPct(metrics.return1Y) : "-"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">30D volatility</dt>
              <dd className="num font-medium text-ink">
                {metrics.volatility30D !== null ? `${metrics.volatility30D.toFixed(1)}%` : "-"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">20D avg vol</dt>
              <dd className="num font-medium text-ink">
                {metrics.avgVol20D !== null ? metrics.avgVol20D.toLocaleString("en-IN") : "-"}
              </dd>
            </div>
          </dl>
          {metrics.unadjusted && metrics.unadjusted.length > 0 && (
            <p className="mt-2 text-xs text-muted">
              Prices are adjusted for splits and bonus issues of 2:1 or more. A large one-day fall on{" "}
              {metrics.unadjusted.slice(-3).map(shortDate).join(", ")} was not adjusted: it may be a smaller bonus issue or a real
              market move, so the figures above may include it.
            </p>
          )}
        </>
      )}
    </div>
  );
}
