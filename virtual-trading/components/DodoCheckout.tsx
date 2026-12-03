"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass, cx, Notice } from "./ui";
import { checkoutErrorMessage, isRetryableConfirmStatus } from "@/lib/dodo-client";

type Status = { tone: "info" | "up" | "down"; text: string } | null;

// Sends the buyer to Dodo's hosted checkout for a plan. Card, UPI and bank
// details are typed on Dodo's page and never reach BrokerLens. Plus is granted
// by the server only after it reads the payment back from Dodo.
export function DodoCheckout({ plan, label, testMode }: { plan: string; label: string; testMode: boolean }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  async function start() {
    setBusy(true);
    setStatus(null);
    const res = await fetch("/api/billing/dodo/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    }).catch(() => null);
    const out = await res?.json().catch(() => ({}));
    if (!res?.ok || typeof out?.checkoutUrl !== "string") {
      setBusy(false);
      setStatus({ tone: "down", text: checkoutErrorMessage(res ? res.status : null, out?.error) });
      return;
    }
    window.location.assign(out.checkoutUrl);
  }

  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={start} disabled={busy} className={cx(buttonClass("primary"), "w-full py-3")}>
        {busy ? "Opening payment" : `Pay for ${label}`}
      </button>
      {testMode && <p className="text-xs text-warn">Test mode: no real money moves. Use the test payment options on the payment page.</p>}
      {status && <Notice tone={status.tone}>{status.text}</Notice>}
    </div>
  );
}

// Shown when the buyer lands back on /plus from Dodo (it adds payment_id and
// status to the address). Asks the server to confirm, retrying a few times
// because UPI can take a moment, then refreshes the page.
export function DodoReturn({ paymentId, status }: { paymentId: string; status: string }) {
  const router = useRouter();
  const [state, setState] = useState<Status>(
    status === "succeeded" || status === "processing"
      ? { tone: "info", text: "Confirming your payment..." }
      : { tone: "down", text: "The payment was not completed. If money did leave your account, Plus turns on by itself once the payment clears; otherwise write to letmeknow@brokerlens.in." },
  );

  useEffect(() => {
    if (status !== "succeeded" && status !== "processing") return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 6 && !cancelled; attempt++) {
        const res = await fetch("/api/billing/dodo/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ payment_id: paymentId }),
        }).catch(() => null);
        const out = await res?.json().catch(() => ({}));
        if (cancelled) return;
        if (res?.ok && out?.ok) {
          setState({ tone: "up", text: "Payment confirmed. Plus is active." });
          router.replace("/plus");
          router.refresh();
          return;
        }
        // Retry transient upstream/network errors (5xx, 429, null) as well as 202 processing.
        if (!isRetryableConfirmStatus(res ? res.status : null)) {
          setState({ tone: "down", text: out?.error ?? "We could not confirm the payment." });
          return;
        }
        if (attempt < 5) await new Promise((r) => setTimeout(r, 2500));
      }
      if (!cancelled) {
        setState({
          tone: "info",
          text: "Your payment is still processing. Plus turns on automatically once it clears; refresh in a minute.",
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [paymentId, status, router]);

  return state ? <Notice tone={state.tone}>{state.text}</Notice> : null;
}
