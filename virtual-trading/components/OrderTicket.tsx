"use client";

import { useActionState, useEffect, useEffectEvent, useMemo, useState } from "react";
import Link from "next/link";
import { placeOrderAction, type OrderActionState } from "@/app/(app)/actions";
import {
  buyLegFor,
  intradayRoundTrip,
  PRICE_MOVE_BUFFER_PCT,
  sellLegFor,
  type DeliveryFees,
  type IntradayFees,
  type LegCharges,
} from "@/lib/trade-costs";
import {
  buyReserve,
  GTT_DAYS,
  maxBuyQty,
  maxMisQty,
  misEntryReference,
  misReserve,
  misTermsError,
  MIS_MARGIN_PCT,
  ORDER_TYPE_LABEL,
  priceTermsError,
  type OrderType,
  type Product,
  type Validity,
} from "@/lib/fills";
import { inr, inrWhole, shortDate, signedInr, pnlTone } from "@/lib/format";
import { buttonClass, cx, Notice } from "./ui";

export interface TicketBroker {
  id: string;
  brand: string;
  fees: DeliveryFees;
  intraday: IntradayFees;
}

interface Props {
  symbol: string;
  name: string;
  lastClose: number;
  lastCloseDate: string;
  defaultSide: "BUY" | "SELL";
  currentBroker: TicketBroker;
  rankable: TicketBroker[];
  freeCash: number;
  freeShares: number;
  avgCost: number | null;
  targetTradeDate: string;
  // True when the practice market's session is not open right now, so the
  // order is in before its session opens and a market order takes the open.
  beforeOpen: boolean;
  // Idempotency key generated on the server for this render.
  clientOrderId: string;
}

const INITIAL: OrderActionState = { status: "idle", message: "" };
const BUY_SIZES = [10_000, 25_000, 50_000, 1_00_000];

function addDays(iso: string, days: number): string {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** One plain sentence on when, and at what price, this order would fill. */
function fillSentence(side: "BUY" | "SELL", type: OrderType, price: number | null, validity: Validity, beforeOpen: boolean, target: string) {
  const day = shortDate(target);
  const when = validity === "GTT" ? `on any session from ${day} to ${shortDate(addDays(target, GTT_DAYS))}` : `on ${day}`;
  if (type === "MARKET") {
    return beforeOpen
      ? `After-market order: fills at the ${day} open (9:15).`
      : `Fills at today's ${day} close (15:30). This practice market has each day's open, high, low and close, not every tick.`;
  }
  if (price === null) return "Enter a price to see when it fills.";
  if (type === "LIMIT") {
    return side === "BUY"
      ? `Buys at ${inr(price)} or lower if the price trades below ${inr(price)} ${when}.${beforeOpen ? " If the session opens below it, you get the open." : ""}`
      : `Sells at ${inr(price)} or higher if the price trades above ${inr(price)} ${when}.${beforeOpen ? " If the session opens above it, you get the open." : ""}`;
  }
  return side === "SELL"
    ? `Sells at market if the price falls to ${inr(price)} ${when}. A gap below the trigger fills at the lower open.`
    : `Buys at market if the price rises to ${inr(price)} ${when}. A gap above the trigger fills at the higher open.`;
}

function misSentence(side: "BUY" | "SELL", type: OrderType, entry: number | null, stop: number | null, target: number | null, target_day: string) {
  const day = shortDate(target_day);
  const verb = side === "BUY" ? "Buys" : "Short-sells";
  const enter =
    type === "MARKET"
      ? `${verb} at the ${day} open`
      : entry === null
        ? `${verb} once your entry price is set`
        : type === "LIMIT"
          ? `${verb} at ${inr(entry)} if the price trades ${side === "BUY" ? "below" : "above"} it on ${day}`
          : `${verb} at market if the price ${side === "BUY" ? "rises" : "falls"} to ${inr(entry)} on ${day}`;
  const exits = [stop !== null ? `your stop-loss at ${inr(stop)}` : null, target !== null ? `your target at ${inr(target)}` : null].filter(Boolean);
  const exitText = exits.length ? `, then exits at ${exits.join(" or ")} if reached (the stop counts first if the day reached both)` : "";
  return `Intraday: ${enter}${exitText}. Anything still open is squared off at the 15:30 close.`;
}

function legFor(side: "BUY" | "SELL", price: number, qty: number, fees: DeliveryFees): LegCharges {
  return side === "BUY" ? buyLegFor(price, qty, fees) : sellLegFor(price, qty, fees);
}

export function OrderTicket(props: Props) {
  const { symbol, lastClose, currentBroker, rankable, freeCash, freeShares, avgCost } = props;
  const [side, setSide] = useState<"BUY" | "SELL">(props.defaultSide === "SELL" && freeShares > 0 ? "SELL" : "BUY");
  const [qtyText, setQtyText] = useState("");
  const [product, setProduct] = useState<Product>("CNC");
  const [stopText, setStopText] = useState("");
  const [targetText, setTargetText] = useState("");
  const [orderType, setOrderType] = useState<OrderType>("MARKET");
  const [validity, setValidity] = useState<Validity>("DAY");
  const [priceText, setPriceText] = useState(lastClose.toFixed(2));
  const [clientOrderId, setClientOrderId] = useState(props.clientOrderId);
  const [state, formAction, pending] = useActionState(async (prev: OrderActionState, fd: FormData) => {
    const next = await placeOrderAction(prev, fd);
    if (next.status === "ok") {
      setQtyText("");
      // A new key for the next order; repeats of this one stay deduplicated.
      setClientOrderId(crypto.randomUUID());
    }
    return next;
  }, INITIAL);

  const qty = /^\d+$/.test(qtyText) ? Number(qtyText) : 0;
  const needsPrice = orderType !== "MARKET";
  const enteredPrice = needsPrice && /^\d+(\.\d{0,2})?$/.test(priceText) ? Number(priceText) : null;
  const limitPrice = orderType === "LIMIT" ? enteredPrice : null;
  const triggerPrice = orderType === "SL_M" ? enteredPrice : null;
  const mis = product === "MIS";
  const parsePrice = (t: string) => (/^\d+(\.\d{0,2})?$/.test(t.trim()) ? Number(t.trim()) : null);
  const stopLoss = mis ? parsePrice(stopText) : null;
  const target = mis ? parsePrice(targetText) : null;
  const badExitInput = mis && ((stopText.trim() !== "" && stopLoss === null) || (targetText.trim() !== "" && target === null));
  const termsError =
    (needsPrice ? priceTermsError(side, orderType, limitPrice, triggerPrice, lastClose) : null) ??
    (mis
      ? misTermsError({
          side,
          type: orderType,
          validity,
          sessionOpen: !props.beforeOpen,
          entryRef: misEntryReference(orderType, lastClose, limitPrice, triggerPrice),
          stopLoss,
          target,
        })
      : null) ??
    (badExitInput ? "Prices are numbers with up to two decimals." : null);
  // Estimates use the price the order is most likely to fill at.
  const estPrice = enteredPrice ?? lastClose;
  const maxBuy = useMemo(
    () =>
      mis
        ? maxMisQty(orderType, lastClose, limitPrice, triggerPrice, freeCash, currentBroker.intraday)
        : maxBuyQty(orderType, lastClose, limitPrice, triggerPrice, freeCash, currentBroker.fees),
    [mis, orderType, lastClose, limitPrice, triggerPrice, freeCash, currentBroker.fees, currentBroker.intraday],
  );
  const leg = qty > 0 ? legFor(side, estPrice, qty, currentBroker.fees) : null;
  const reserve =
    qty > 0
      ? mis
        ? misReserve(orderType, lastClose, limitPrice, triggerPrice, qty, currentBroker.intraday)
        : side === "BUY"
          ? buyReserve(orderType, lastClose, limitPrice, triggerPrice, qty, currentBroker.fees)
          : 0
      : 0;
  const misCharges = mis && qty > 0 ? intradayRoundTrip(estPrice, qty, currentBroker.intraday) : 0;

  const overCash = (mis || side === "BUY") && qty > 0 && reserve > freeCash;
  const overShares = !mis && side === "SELL" && qty > freeShares;
  const canSubmit = qty > 0 && !overCash && !overShares && !termsError && !pending;

  const chooseType = (t: OrderType) => {
    setOrderType(t);
    if (t === "MARKET") setValidity("DAY");
    // Start a stop a little beyond the last close, on the side it must sit.
    const start = t === "SL_M" ? lastClose * (side === "SELL" ? 0.97 : 1.03) : lastClose;
    setPriceText(start.toFixed(2));
  };
  const chooseProduct = (p: Product) => {
    setProduct(p);
    if (p === "MIS") {
      setValidity("DAY");
      // No live price mid-session, so an intraday entry then needs a price.
      if (orderType === "MARKET" && !props.beforeOpen) chooseType("LIMIT");
    }
    if (p === "CNC" && side === "SELL" && freeShares === 0) setSide("BUY");
  };
  const chooseSide = (s: "BUY" | "SELL") => {
    setSide(s);
    if (orderType === "SL_M") setPriceText((lastClose * (s === "SELL" ? 0.97 : 1.03)).toFixed(2));
  };

  // The phone dock's Buy and Sell go through the ticket's own rules (the
  // stop-loss trigger flips side, intraday picks a price), exactly as tapping
  // the ticket's buttons would, always with the latest state.
  const fromDock = useEffectEvent((requested: "BUY" | "SELL") => {
    if (requested === "SELL" && freeShares === 0 && product === "CNC") chooseProduct("MIS");
    chooseSide(requested);
  });
  useEffect(() => {
    const onDockSide = (e: Event) => {
      const requested = (e as CustomEvent<{ side?: "BUY" | "SELL" }>).detail?.side;
      if (requested === "BUY" || requested === "SELL") fromDock(requested);
    };
    window.addEventListener("bl:trade-side", onDockSide);
    return () => window.removeEventListener("bl:trade-side", onDockSide);
  }, []);

  // Several brokers often tie (every free-delivery broker costs the same on a
  // buy), so report how many share the lowest charge instead of implying the
  // alphabetical tie-break winner is uniquely cheapest.
  const cheapest = useMemo(() => {
    if (!leg || rankable.length === 0) return null;
    const costs = rankable.map((b) => ({
      brand: b.brand,
      charges: mis ? intradayRoundTrip(estPrice, qty, b.intraday) : legFor(side, estPrice, qty, b.fees).totalCharges,
    }));
    const min = Math.min(...costs.map((c) => c.charges));
    const tied = costs.filter((c) => Math.abs(c.charges - min) < 0.005).sort((a, b) => a.brand.localeCompare(b.brand));
    return { brand: tied[0].brand, charges: min, others: tied.length - 1 };
  }, [leg, rankable, side, estPrice, qty, mis]);

  const currentIsRankable = rankable.some((b) => b.id === currentBroker.id);
  const saving = leg && cheapest ? (mis ? misCharges : leg.totalCharges) - cheapest.charges : 0;
  const estPnl = side === "SELL" && leg && avgCost !== null ? leg.turnover - leg.totalCharges - avgCost * qty : null;

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <input type="hidden" name="symbol" value={symbol} />
      <input type="hidden" name="side" value={side} />
      <input type="hidden" name="clientOrderId" value={clientOrderId} />
      <input type="hidden" name="orderType" value={orderType} />
      <input type="hidden" name="product" value={product} />
      {mis && <input type="hidden" name="stopLossPrice" value={stopText.trim()} />}
      {mis && <input type="hidden" name="targetPrice" value={targetText.trim()} />}
      <input type="hidden" name="validity" value={validity} />
      {orderType === "LIMIT" && <input type="hidden" name="limitPrice" value={priceText} />}
      {orderType === "SL_M" && <input type="hidden" name="triggerPrice" value={priceText} />}

      <div role="radiogroup" aria-label="Product" className="flex gap-1 text-sm">
        {(["CNC", "MIS"] as const).map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={product === p}
            onClick={() => chooseProduct(p)}
            className={cx(
              "flex-1 rounded-lg border px-3 py-1.5 font-medium transition-colors",
              product === p ? "border-accent bg-accent-soft text-accent-ink" : "border-line text-muted hover:text-ink",
            )}
          >
            {p === "CNC" ? "Delivery (CNC)" : "Intraday (MIS)"}
          </button>
        ))}
      </div>

      <div role="radiogroup" aria-label="Order side" className="grid grid-cols-2 gap-1 rounded-xl bg-sub p-1">
        {(["BUY", "SELL"] as const).map((s) => {
          const disabled = s === "SELL" && freeShares === 0 && !mis;
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={side === s}
              disabled={disabled}
              onClick={() => chooseSide(s)}
              title={disabled ? "You hold no free shares of this stock" : undefined}
              className={cx(
                "rounded-lg py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                side === s ? (s === "BUY" ? "bg-up text-invert" : "bg-down text-invert") : "text-muted hover:text-ink",
              )}
            >
              {s === "BUY" ? "Buy" : mis ? "Sell (short)" : "Sell"}
            </button>
          );
        })}
      </div>

      <div role="radiogroup" aria-label="Order type" className="flex gap-1 text-sm">
        {(["MARKET", "LIMIT", "SL_M"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={orderType === t}
            disabled={mis && t === "MARKET" && !props.beforeOpen}
            title={mis && t === "MARKET" && !props.beforeOpen ? "No live price mid-session: use a limit or stop-loss entry" : undefined}
            onClick={() => chooseType(t)}
            className={cx(
              "flex-1 rounded-lg border px-3 py-1.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              orderType === t ? "border-accent bg-accent-soft text-accent-ink" : "border-line text-muted hover:text-ink",
            )}
          >
            {ORDER_TYPE_LABEL[t]}
          </button>
        ))}
      </div>

      {needsPrice && (
        <div>
          <label htmlFor="price" className="mb-1.5 flex items-center justify-between text-sm">
            <span className="font-medium text-ink">{orderType === "LIMIT" ? "Limit price" : "Trigger price"}</span>
            <span className="text-xs text-muted">Last close {inr(lastClose)}</span>
          </label>
          <input
            id="price"
            inputMode="decimal"
            autoComplete="off"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value.replace(/[^\d.]/g, "").slice(0, 10))}
            aria-invalid={termsError !== null}
            className={cx(
              "num w-full rounded-xl border bg-raised px-4 py-3 text-lg text-ink focus:outline-none",
              termsError ? "border-down" : "border-line-strong focus:border-accent",
            )}
          />
          {termsError && <p className="mt-2 text-sm text-down">{termsError}</p>}
        </div>
      )}

      <div>
        <label htmlFor="qty" className="mb-1.5 flex items-center justify-between text-sm">
          <span className="font-medium text-ink">Quantity (shares)</span>
          <span className="text-xs text-muted">
            {mis || side === "BUY" ? (
              <>Up to <span className="num">{maxBuy.toLocaleString("en-IN")}</span> {mis ? "on margin" : "with free cash"}</>
            ) : (
              <><span className="num">{freeShares.toLocaleString("en-IN")}</span> free to sell</>
            )}
          </span>
        </label>
        <input
          id="qty"
          name="qty"
          inputMode="numeric"
          autoComplete="off"
          value={qtyText}
          onChange={(e) => setQtyText(e.target.value.replace(/[^\d]/g, "").slice(0, 7))}
          placeholder="0"
          aria-invalid={overCash || overShares}
          className={cx(
            "num w-full rounded-xl border bg-raised px-4 py-3 text-lg text-ink focus:outline-none",
            overCash || overShares ? "border-down" : "border-line-strong focus:border-accent",
          )}
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {mis || side === "BUY"
            ? BUY_SIZES.map((amt) => {
                const q = Math.min(Math.floor(amt / lastClose), maxBuy);
                return (
                  <button
                    key={amt}
                    type="button"
                    disabled={q < 1}
                    onClick={() => setQtyText(String(q))}
                    className="rounded-full border border-line px-3 py-1 text-xs text-muted hover:border-accent hover:text-accent-ink disabled:opacity-40"
                  >
                    About {inrWhole(amt)}
                  </button>
                );
              })
            : [0.25, 0.5, 1].map((f) => {
                const q = Math.max(1, Math.floor(freeShares * f));
                return (
                  <button
                    key={f}
                    type="button"
                    disabled={freeShares === 0}
                    onClick={() => setQtyText(String(f === 1 ? freeShares : q))}
                    className="rounded-full border border-line px-3 py-1 text-xs text-muted hover:border-accent hover:text-accent-ink disabled:opacity-40"
                  >
                    {f === 1 ? "All" : `${f * 100}%`}
                  </button>
                );
              })}
        </div>
        {overCash && (
          <p className="mt-2 text-sm text-down">
            That needs about {inr(reserve)} and you have {inr(freeCash)} free. The most you can {mis ? "trade" : "buy"} is {maxBuy} shares.
          </p>
        )}
        {overShares && <p className="mt-2 text-sm text-down">You can sell at most {freeShares} shares right now.</p>}
      </div>

      {mis && (
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["stop", "Stop-loss (optional)", stopText, setStopText],
              ["target", "Target (optional)", targetText, setTargetText],
            ] as const
          ).map(([id, label, value, set]) => (
            <div key={id}>
              <label htmlFor={`mis-${id}`} className="mb-1.5 block text-sm font-medium text-ink">
                {label}
              </label>
              <input
                id={`mis-${id}`}
                inputMode="decimal"
                autoComplete="off"
                value={value}
                placeholder="None"
                onChange={(e) => set(e.target.value.replace(/[^\d.]/g, "").slice(0, 10))}
                className="num w-full rounded-xl border border-line-strong bg-raised px-3 py-2.5 text-ink focus:border-accent focus:outline-none"
              />
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span className="font-medium text-ink">Validity</span>
        {(["DAY", "GTT"] as const).map((v) => {
          const disabled = v === "GTT" && (orderType === "MARKET" || mis);
          return (
            <label key={v} className={cx("inline-flex items-center gap-1.5", disabled ? "text-faint" : "text-ink")}>
              <input
                type="radio"
                name="validity-choice"
                checked={validity === v}
                disabled={disabled}
                onChange={() => setValidity(v)}
                className="accent-[var(--accent)]"
              />
              {v === "DAY" ? "Day" : "GTT, up to 1 year"}
            </label>
          );
        })}
        {mis ? (
          <span className="text-xs text-muted">Intraday orders last one session</span>
        ) : (
          orderType === "MARKET" && <span className="text-xs text-muted">GTT needs a limit or stop-loss price</span>
        )}
      </div>

      <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-ink">
        {mis
          ? misSentence(side, orderType, orderType === "MARKET" ? null : enteredPrice, stopLoss, target, props.targetTradeDate)
          : fillSentence(side, orderType, enteredPrice, validity, props.beforeOpen, props.targetTradeDate)}
      </p>

      <div className="rounded-xl border border-line bg-sub p-4 text-sm">
        <div className="mb-3 text-xs text-muted">
          Estimate at {needsPrice && enteredPrice ? `your ${orderType === "LIMIT" ? "limit" : "trigger"} of ${inr(estPrice)}` : `the ${shortDate(props.lastCloseDate)} close of ${inr(lastClose)}`}{" "}
          with {currentBroker.brand}&apos;s fees. The actual fill price will differ.
        </div>
        <dl className="grid grid-cols-2 gap-y-1.5">
          <dt className="text-muted">Order value</dt>
          <dd className="num text-right text-ink">{leg ? inr(leg.turnover) : "-"}</dd>
          {!mis && (
            <>
              <dt className="text-muted">Charges and taxes</dt>
              <dd className="num text-right text-ink">{leg ? inr(leg.totalCharges) : "-"}</dd>
            </>
          )}
          {mis ? (
            <>
              <dt className="text-muted">Round trip, if closed at the same price</dt>
              <dd className="num text-right text-ink">{leg ? inr(misCharges) : "-"}</dd>
              <dt className="font-medium text-ink">Margin blocked ({Math.round(MIS_MARGIN_PCT * 100)}%, up to {Math.round(1 / MIS_MARGIN_PCT)}x)</dt>
              <dd className="num text-right font-medium text-ink">{leg ? inr(reserve) : "-"}</dd>
            </>
          ) : side === "BUY" ? (
            <>
              <dt className="font-medium text-ink">Cash reserved now</dt>
              <dd className="num text-right font-medium text-ink">{leg ? inr(reserve) : "-"}</dd>
            </>
          ) : (
            <>
              <dt className="font-medium text-ink">You would receive</dt>
              <dd className="num text-right font-medium text-ink">{leg ? inr(leg.turnover - leg.totalCharges) : "-"}</dd>
              {estPnl !== null && (
                <>
                  <dt className="text-muted">P&amp;L on these shares</dt>
                  <dd className={cx("num text-right", pnlTone(estPnl))}>{signedInr(estPnl)}</dd>
                </>
              )}
            </>
          )}
        </dl>
        {leg && !mis && (
          <details className="mt-3 text-xs text-muted">
            <summary className="cursor-pointer select-none text-accent-ink">Itemised charges</summary>
            <dl className="mt-2 grid grid-cols-2 gap-y-1">
              <dt>Brokerage</dt>
              <dd className="num text-right">{inr(leg.brokerage)}</dd>
              <dt>STT (0.1%)</dt>
              <dd className="num text-right">{inr(leg.stt)}</dd>
              <dt>Exchange and SEBI fees</dt>
              <dd className="num text-right">{inr(leg.exchangeCharges + leg.sebiCharges)}</dd>
              <dt>Stamp duty (buy only)</dt>
              <dd className="num text-right">{inr(leg.stampDuty)}</dd>
              <dt>GST (18%)</dt>
              <dd className="num text-right">{inr(leg.gst)}</dd>
              <dt>DP charge (sell only)</dt>
              <dd className="num text-right">{inr(leg.dpCharge)}</dd>
            </dl>
            {side === "BUY" && (
              <p className="mt-2">
                {orderType === "LIMIT"
                  ? "Cash reserved is the cost at your limit price, the most this order can pay."
                  : `Cash reserved includes ${PRICE_MOVE_BUFFER_PCT * 100}% headroom for the price moving before the fill.`}{" "}
                Anything unused stays in your balance.
              </p>
            )}
          </details>
        )}
      </div>

      {leg && cheapest && (
        <div className="rounded-xl border border-accent/30 bg-accent-soft px-4 py-3 text-sm text-ink">
          {saving >= 1 ? (
            <>
              The same order would cost <span className="num font-semibold">{inr(cheapest.charges)}</span> in charges at{" "}
              <span className="font-semibold">{cheapest.brand}</span>
              {cheapest.others > 0 && ` and ${cheapest.others} other ${cheapest.others === 1 ? "broker" : "brokers"} with the same charge`},{" "}
              <span className="num">{inr(saving)}</span> less than at {currentBroker.brand}.{" "}
              <Link prefetch={false} href="/costs" className="font-medium text-accent-ink underline-offset-2 hover:underline">
                Compare brokers for your trades
              </Link>
            </>
          ) : currentIsRankable ? (
            <>
              {currentBroker.brand} has the lowest charges for this order among the {rankable.length} brokers with a full
              fee schedule on file.
            </>
          ) : (
            <>
              Lowest charges for this order among the {rankable.length} fully documented brokers: {cheapest.brand} at{" "}
              <span className="num">{inr(cheapest.charges)}</span>.
            </>
          )}
        </div>
      )}

      {state.status === "ok" && (
        <Notice tone="up">
          {state.message} Its first chance to fill is the {shortDate(state.targetTradeDate)} session.{" "}
          <Link prefetch={false} href="/orders" className="font-medium text-accent-ink underline-offset-2 hover:underline">
            Track it in Orders
          </Link>
        </Notice>
      )}
      {state.status === "error" && <Notice tone="down">{state.message}</Notice>}

      <button type="submit" disabled={!canSubmit} className={cx(buttonClass("primary"), "py-3 text-base")}>
        {pending ? "Placing order" : side === "BUY" ? "Place buy order" : "Place sell order"}
      </button>
    </form>
  );
}
