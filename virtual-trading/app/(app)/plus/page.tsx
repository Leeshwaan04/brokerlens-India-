import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getCurrentAccount } from "@/lib/auth";
import { getPlusStatus, PLANS, razorpayConfig, TRIAL_DAYS, type PlanId } from "@/lib/billing";
import { track } from "@/lib/events";
import { PlusCheckout } from "@/components/PlusCheckout";
import { DodoCheckout, DodoReturn } from "@/components/DodoCheckout";
import { dodoConfig, dodoOpenTo } from "@/lib/dodo";
import { buttonClass, Card, CardTitle, Notice, PageHeader, Pill } from "@/components/ui";

export const metadata: Metadata = { title: "BrokerLens Plus" };

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;

export default async function PlusPage({ searchParams }: { searchParams: Promise<{ from?: string; payment_id?: string; status?: string }> }) {
  const current = await getCurrentAccount();
  if (!current) redirect("/sign-in");
  if (!current.account) redirect("/onboarding/broker");
  const status = await getPlusStatus(current.userId);
  const { active, trial } = status;
  const until = status.until?.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  // Dodo takes priority when it is configured; otherwise Razorpay; otherwise payments are off.
  const dodoCfg = dodoConfig();
  // While Dodo is limited to named users (a trial run), everyone else sees payments as not open yet.
  const dodo = dodoCfg && dodoOpenTo(dodoCfg, current.userId) ? dodoCfg : null;
  const cfg = dodo ?? (dodoCfg ? null : razorpayConfig());
  const { from, payment_id: returnedPayment, status: returnedStatus } = await searchParams;
  const accountId = current.account.id;
  const source = from === "statement" || from === "chart" || from === "layouts" ? from : "direct";
  after(() => track("plus_viewed", { active, trial, from: source }, accountId));

  return (
    <>
      <PageHeader
        title="BrokerLens Plus"
        subtitle="The practice market stays free for everyone. Plus adds tools for people who practise seriously."
        action={active ? <Pill tone="up">{trial ? "Plus trial" : "Plus active"}</Pill> : undefined}
      />

      {dodo && returnedPayment && /^[A-Za-z0-9_-]{6,64}$/.test(returnedPayment) && (
        <div className="mb-6">
          <DodoReturn paymentId={returnedPayment} status={typeof returnedStatus === "string" ? returnedStatus : ""} />
        </div>
      )}

      {from === "statement" && !active && (
        <div className="mb-6">
          <Notice tone="info">Downloading your full statement is part of Plus.</Notice>
        </div>
      )}

      {from === "chart" && !active && (
        <div className="mb-6">
          <Notice tone="info">The extra chart indicators are part of Plus. The chart itself, and its other indicators, stay free.</Notice>
        </div>
      )}

      {from === "layouts" && !active && (
        <div className="mb-6">
          <Notice tone="info">Saving chart layouts is part of Plus. Layouts you saved before are kept and come back with Plus.</Notice>
        </div>
      )}

      {active && trial && until && (
        <div className="mb-6">
          <Notice tone="up">
            Your free {TRIAL_DAYS}-day Plus trial runs until {until}. Nothing is charged when it ends, and Plus never renews by
            itself. A pass bought now starts after the trial.{" "}
            <Link prefetch={false} href="/trade" className="font-medium text-accent-ink underline-offset-2 hover:underline">
              Try the extra indicators on any stock
            </Link>
          </Notice>
        </div>
      )}

      {active && !trial && until && (
        <div className="mb-6">
          <Notice tone="up">
            Plus is active until {until}. Buying again adds time from that date.{" "}
            <a href="/api/reports/statement" className="font-medium text-accent-ink underline-offset-2 hover:underline">
              Download your statement
            </a>
          </Notice>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardTitle>What Plus includes</CardTitle>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-muted">
            <li>
              <span className="text-ink">More chart indicators, with your own settings.</span> MACD, Stochastic, ADX and DMI, ATR,
              Supertrend, Ichimoku cloud, on-balance volume, money flow index, a rolling VWAP worked out from daily prices, pivot
              points and Fibonacci retracement, on the chart of every stock you can practise with.
            </li>
            <li>
              <span className="text-ink">Saved chart layouts.</span> Keep up to 10 chart set-ups (chart type, timeframe, and
              indicators with their settings) under names of your own, and open them on any device you sign in on.
            </li>
            <li>
              <span className="text-ink">Your full practice statement.</span> Every order with its fill, each charge and tax
              (brokerage, STT, exchange and SEBI fees, stamp duty, GST, DP), and the cash it moved or its intraday P&amp;L, as a
              spreadsheet file, like the statement a broker gives you.
            </li>
            <li>
              <span className="text-ink">The same free practice market.</span> Nothing you can do today is taken away. Rankings
              of brokers stay ordered by cost alone, paid or not.
            </li>
          </ul>
          <p className="mt-4 text-xs text-faint">
            A one-time payment for a fixed period, with no automatic renewal. Payments are processed by {dodoCfg ? "Dodo Payments" : "Razorpay"}; your card,
            UPI or bank details go to them and never reach BrokerLens. Plus is for practice and learning, not investment
            advice.
          </p>
          <p className="mt-2 text-xs text-faint">
            Passes are non-refundable once bought; a charge made in error, such as a second payment for one checkout, is
            refunded in full.{" "}
            <a href="https://www.brokerlens.in/terms-of-service/#plus-payments" className="text-accent-ink underline underline-offset-2">
              Payment and refund terms
            </a>
          </p>
        </Card>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          {(Object.keys(PLANS) as PlanId[]).map((id) => {
            const p = PLANS[id];
            return (
              <Card key={id}>
                <h2 className="font-semibold text-ink">{p.label}</h2>
                <div className="num mt-2 text-3xl font-semibold text-ink">{rupees(p.amountPaise)}</div>
                <p className="mt-1 text-xs text-muted">
                  {id === "plus_year" ? `About ${rupees(Math.round(p.amountPaise / 12 / 100) * 100)} a month` : "For 30 days"}
                </p>
                <div className="mt-4">
                  {dodo ? (
                    <DodoCheckout plan={id} label={p.label} testMode={dodo.mode === "test"} />
                  ) : cfg ? (
                    <PlusCheckout plan={id} label={p.label} testMode={cfg.mode === "test"} />
                  ) : (
                    <p className="text-sm text-muted">Payments are not available yet.</p>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      <p className="mt-6 text-sm text-muted">
        Questions about a payment? Email <span className="font-medium text-ink">letmeknow@brokerlens.in</span>.{" "}
        <Link prefetch={false} href="/account" className={buttonClass("ghost", "sm")}>
          Back to account
        </Link>
      </p>
    </>
  );
}
