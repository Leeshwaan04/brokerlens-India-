"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "./ui";

const ITEMS = [
  { href: "/dashboard", shortLabel: "Home", label: "Dashboard" },
  { href: "/trade", shortLabel: "Trade", label: "Trade" },
  { href: "/portfolio", shortLabel: "Holdings", label: "Holdings" },
  { href: "/orders", shortLabel: "Orders", label: "Orders" },
  { href: "/performance", shortLabel: "Stats", label: "Performance" },
  { href: "/costs", shortLabel: "Costs", label: "Broker costs" },
] as const;

const MOBILE_ITEMS = [
  { href: "/dashboard", label: "Home" },
  { href: "/trade", label: "Trade" },
  { href: "/portfolio", label: "Holdings" },
  { href: "/orders", label: "Orders" },
  { href: "/costs", label: "Costs" },
] as const;

function TabIcon({ href, active }: { href: string; active: boolean }) {
  const stroke = active ? "2" : "1.6";
  if (href === "/dashboard") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z" />
      </svg>
    );
  }
  if (href === "/trade") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 17l6-6 4 4 8-8" />
        <path d="M16 7h5v5" />
      </svg>
    );
  }
  if (href === "/portfolio") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="7" width="18" height="14" rx="2" />
        <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    );
  }
  if (href === "/orders") {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v18M17 7.5c0-1.66-2.24-3-5-3s-5 1.34-5 3 2.24 3 5 3 5 1.34 5 3-2.24 3-5 3-5-1.34-5-3" />
    </svg>
  );
}

// Links are not prefetched (to spare the Worker), so a tap may wait for the
// server. While it does, a thin bar on the tapped link shows it was heard; it
// only appears if the wait passes 100ms (app/globals.css .link-hint).
function PendingHint({ at }: { at: "top" | "bottom" }) {
  const { pending } = useLinkStatus();
  return <span aria-hidden className={cx("link-hint", at === "bottom" ? "link-hint-bottom" : "link-hint-top", pending && "is-pending")} />;
}

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="no-scrollbar flex gap-1 overflow-x-auto">
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            prefetch={false}
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "relative whitespace-nowrap rounded-lg px-2 py-1.5 text-sm font-medium transition-colors lg:px-3",
              active ? "bg-accent-soft text-accent-ink" : "text-muted hover:bg-hover hover:text-ink",
            )}
          >
            {/* Tablets get the short names so all six fit beside the logo. */}
            <span className="lg:hidden">{item.shortLabel}</span>
            <span className="hidden lg:inline">{item.label}</span>
            <PendingHint at="bottom" />
          </Link>
        );
      })}
    </nav>
  );
}

/** Fixed thumb-zone bottom tab bar shown on phones and tablets under md (768px). */
export function MobileTabBar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Mobile navigation"
      className="safe-bottom tap-clean fixed inset-x-0 bottom-0 z-30 border-t border-line bg-raised/95 backdrop-blur md:hidden"
    >
      <div className="mx-auto grid max-w-lg grid-cols-5 px-1 pt-1">
        {MOBILE_ITEMS.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              prefetch={false}
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cx(
                "relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-medium transition-colors",
                active ? "text-accent-ink" : "text-muted hover:text-ink",
              )}
            >
              <span className={cx("flex h-7 w-12 items-center justify-center rounded-full", active && "bg-accent-soft")}>
                <TabIcon href={item.href} active={active} />
              </span>
              <span>{item.label}</span>
              <PendingHint at="top" />
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
