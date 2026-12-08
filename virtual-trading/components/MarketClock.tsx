import { getHolidaySet, longDate, marketMoment, PHASE_LABEL } from "@/lib/market-clock";
import { cx } from "./ui";

// The practice market's date and session, always in view cleanly without lag jargon.
export async function MarketClock({ className, bare = false }: { className?: string; bare?: boolean }) {
  const m = marketMoment(await getHolidaySet());
  const title = "Market session follows official NSE open, high, low and close prices.";
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1.5 text-xs text-muted",
        !bare && "rounded-full border border-line bg-sub px-2.5 py-1",
        className,
      )}
    >
      <span
        aria-hidden
        className={cx("h-1.5 w-1.5 rounded-full", m.phase === "open" ? "bg-up" : m.phase === "pre_open" ? "bg-warn" : "bg-faint")}
      />
      <span className="whitespace-nowrap">
        <span className="hidden sm:inline">Session: </span>
        <span className="font-medium text-ink">
          <span className="hidden sm:inline">{longDate(m.date).slice(0, 4)}</span>
          {longDate(m.date).slice(4)}
        </span>
        , {PHASE_LABEL[m.phase]}
      </span>
    </span>
  );
}
