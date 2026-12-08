import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { isDevAuth } from "@/lib/session";
import { LensMark } from "./LensMark";
import { MarketClock } from "./MarketClock";
import { NavLinks } from "./NavLinks";
import { ThemeToggle } from "./ThemeToggle";
import { buttonClass, Pill } from "./ui";

export function AppHeader({
  signedIn,
  brokerBrand,
  showNav = true,
}: {
  signedIn: boolean;
  brokerBrand?: string | null;
  showNav?: boolean;
}) {
  return (
    <header className="safe-top sticky top-0 z-30 border-b border-line bg-raised/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-x-2 px-3 py-2.5 sm:gap-x-4 sm:px-6 md:gap-x-6 md:py-3">
        <Link prefetch={false} href={signedIn ? "/dashboard" : "/"} className="flex shrink-0 items-center gap-2 text-ink">
          <LensMark />
          <span className="text-sm font-semibold tracking-tight sm:text-base">BrokerLens</span>
          <span className="hidden text-sm text-muted xl:inline">Virtual Trading</span>
        </Link>

        {signedIn && showNav && (
          // min-w-0: the links scroll within their space instead of pushing
          // Account and the user menu off the screen.
          <div className="hidden min-w-0 md:block md:flex-1">
            <NavLinks />
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          {signedIn ? (
            <>
              <ThemeToggle />
              <Link prefetch={false} href="/account" className="whitespace-nowrap text-xs font-medium text-muted hover:text-ink sm:text-sm">
                Account
              </Link>
              {isDevAuth() ? <span className="shrink-0 whitespace-nowrap"><Pill tone="warn">Local dev</Pill></span> : <UserButton />}
            </>
          ) : (
            <>
              <ThemeToggle />
              <Link prefetch={false} href="/sign-in" className={buttonClass("ghost", "sm")}>
                Sign in
              </Link>
              <Link prefetch={false} href="/sign-up" className={buttonClass("primary", "sm")}>
                Start
              </Link>
            </>
          )}
        </div>
      </div>
      {signedIn && (
        // The practice date and broker get their own slim line at every width,
        // so the header row keeps room for all six links.
        <div className="border-t border-line">
          <div data-testid="market-context" className="mx-auto flex max-w-6xl items-center justify-center gap-x-4 px-3 py-1 sm:justify-end sm:px-6">
            <MarketClock bare />
            {brokerBrand && (
              <Link prefetch={false} href="/broker" className="hidden text-xs text-muted hover:text-ink sm:inline" title="Change practice broker">
                Practising with <span className="font-medium text-ink">{brokerBrand}</span>
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
