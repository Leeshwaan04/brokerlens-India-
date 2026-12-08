import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/AppHeader";
import { IndexStrip } from "@/components/IndexStrip";
import { MobileTabBar } from "@/components/NavLinks";
import { SiteFooter } from "@/components/SiteFooter";
import { getCurrentAccount } from "@/lib/auth";
import { getBrokerById } from "@/lib/brokers";

// Private to each user: never indexed.
export const metadata: Metadata = { robots: { index: false, follow: false } };

// Shell for every signed-in page. Each page still does its own auth and
// onboarding redirect: a layout is not re-rendered on client-side navigation
// between its pages, so it cannot be the only gate.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const current = await getCurrentAccount();
  const broker = current?.account ? await getBrokerById(current.account.brokerId) : null;
  const brokerBrand = broker?.brand ?? null;

  return (
    <>
      <AppHeader signedIn={current !== null} brokerBrand={brokerBrand} />
      {current?.account && <IndexStrip />}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-24 sm:px-6 md:py-8 md:pb-8">{children}</main>
      <div className="app-footer-pad">
        <SiteFooter />
      </div>
      {current?.account && <MobileTabBar />}
    </>
  );
}
