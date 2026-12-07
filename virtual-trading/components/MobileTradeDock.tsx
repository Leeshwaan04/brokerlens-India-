"use client";

import { inr } from "@/lib/format";
import { buttonClass, cx } from "./ui";

// Fixed thumb-zone action dock on phones/tablets (< lg) when viewing a stock on
// /trade, sitting above MobileTabBar so traders never need to scroll past the
// chart just to reach Buy or Sell.
export function MobileTradeDock({
  symbol,
  lastClose,
  freeShares,
}: {
  symbol: string;
  lastClose: number;
  freeShares: number;
}) {
  function openTicket(side: "BUY" | "SELL") {
    window.dispatchEvent(new CustomEvent("bl:trade-side", { detail: { side } }));
    const target = document.getElementById("order-window");
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div
      data-testid="mobile-trade-dock"
      className="tap-clean fixed inset-x-0 bottom-[calc(3.85rem+env(safe-area-inset-bottom))] z-20 border-t border-line bg-raised/95 px-3 py-2 backdrop-blur md:bottom-0 md:pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:hidden"
    >
      <div className="mx-auto flex max-w-lg items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-ink">{symbol}</div>
          <div className="num text-xs text-muted">{inr(lastClose)}</div>
        </div>
        <button
          type="button"
          onClick={() => openTicket("BUY")}
          className={cx(buttonClass("primary", "sm"), "min-h-[40px] flex-1 bg-up text-invert hover:opacity-95")}
        >
          Buy
        </button>
        <button
          type="button"
          onClick={() => openTicket("SELL")}
          title={freeShares === 0 ? "Opens Intraday (MIS) short sell" : undefined}
          className={cx(buttonClass("danger", "sm"), "min-h-[40px] flex-1")}
        >
          Sell
        </button>
      </div>
    </div>
  );
}
