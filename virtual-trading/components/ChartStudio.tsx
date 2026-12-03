"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { deleteChartLayoutAction, saveChartLayoutAction, type LayoutActionResult } from "@/app/(app)/chart-layout-actions";
import type { ChartLayout } from "@/lib/chart-layouts";
import { buttonClass, cx } from "./ui";

interface Handle {
  destroy(): void;
  layout(): Record<string, unknown>;
}

interface Studio {
  mountStudio(
    host: HTMLElement,
    opts: {
      adapter: unknown;
      height?: number;
      storagePrefix?: string;
      plus?: { active: boolean; upgradeUrl: string; module: unknown };
      layout?: unknown;
    },
  ): Promise<Handle>;
  columnsAdapter(symbol: string, url: string): unknown;
}

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  const cached = loading.get(src);
  if (cached) return cached;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading.delete(src);
      reject(new Error(`failed to load ${src}`));
    };
    document.head.append(s);
  });
  loading.set(src, p);
  return p;
}

const FIELD = "rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none";
const LINK = "font-medium text-accent-ink underline-offset-2 hover:underline";

// The chart studio (static files under /charting, built from /charting in the
// repo) for one stock. It loads in the browser only, after the page is
// interactive, so the worker bundle is unaffected. While it loads, or if it
// cannot (blocked script, old browser, no history), the server-rendered
// fallback chart stays on screen.
//
// The Plus indicators are a second file (plus.js). Everyone gets the list;
// it is unlocked when plusActive is true. If plus.js fails to load, the chart
// still draws, without the list.
//
// Saved layouts (Plus): the chart's settings stored under a name on the
// server, so they open on any device. Opening one re-mounts the chart with it;
// the price history is kept by the adapter, so it is not fetched again.
// Render it with key={symbol}, so another stock starts with nothing picked.
export function ChartStudio({
  symbol,
  fallback,
  plusActive,
  layouts: initialLayouts,
}: {
  symbol: string;
  fallback: ReactNode;
  plusActive: boolean;
  layouts: ChartLayout[];
}) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<Handle | null>(null);
  const adapterFor = useRef<{ symbol: string; adapter: unknown } | null>(null);
  const toOpen = useRef<unknown>(undefined);
  const [ready, setReady] = useState(false);
  const [mounts, setMounts] = useState(0);

  const [layouts, setLayouts] = useState(initialLayouts);
  const [selected, setSelected] = useState("");
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    const reopening = adapterFor.current?.symbol === symbol;
    if (!reopening) setReady(false);
    const layout = toOpen.current;
    toOpen.current = undefined;

    (async () => {
      try {
        await loadScript("/charting/lightweight-charts.js");
        await loadScript("/charting/engine.js");
        await loadScript("/charting/plus.js").catch(() => undefined);
        const w = window as unknown as { BrokerLensCharting?: Studio; BrokerLensChartingPlus?: unknown };
        const lib = w.BrokerLensCharting;
        if (!lib || cancelled) return;
        if (!reopening) adapterFor.current = { symbol, adapter: lib.columnsAdapter(symbol, `/api/history/${encodeURIComponent(symbol)}`) };
        const plus = w.BrokerLensChartingPlus ? { active: plusActive, upgradeUrl: "/plus?from=chart", module: w.BrokerLensChartingPlus } : undefined;
        const h = await lib.mountStudio(el, { adapter: adapterFor.current!.adapter, height: 360, storagePrefix: "vt_chart", plus, layout });
        if (cancelled) {
          h.destroy();
          return;
        }
        handle.current = h;
        // mountStudio shows its own message if there is no history; only swap
        // the fallback out when a real chart was drawn.
        setReady(Boolean(el.querySelector(".blc-canvas")));
      } catch {
        /* the fallback stays */
      } finally {
        if (!cancelled) el.style.minHeight = "";
      }
    })();

    return () => {
      cancelled = true;
      handle.current?.destroy();
      handle.current = null;
    };
  }, [symbol, plusActive, mounts]);

  const selectedLayout = layouts.find((l) => l.id === selected) ?? null;

  function open(id: string) {
    setConfirming(false);
    const l = layouts.find((x) => x.id === id);
    setSelected(l ? l.id : "");
    if (!l) return;
    // Keep the space while the chart is rebuilt, so the page does not jump.
    if (host.current) host.current.style.minHeight = `${host.current.offsetHeight}px`;
    toOpen.current = l.prefs;
    setMounts((n) => n + 1);
    setStatus({ ok: true, text: `Opened "${l.name}".` });
  }

  function settle(res: LayoutActionResult, after?: (r: Extract<LayoutActionResult, { ok: true }>) => void) {
    setStatus({ ok: res.ok, text: res.message });
    if (res.ok) {
      setLayouts(res.layouts);
      after?.(res);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const settings = handle.current?.layout();
    if (!settings) return;
    startTransition(async () => {
      settle(await saveChartLayoutAction(draft, settings), (r) => {
        setSelected(r.id ?? "");
        setNaming(false);
      });
    });
  }

  function remove() {
    if (!selectedLayout) return;
    const id = selectedLayout.id;
    startTransition(async () => {
      settle(await deleteChartLayoutAction(id), () => setSelected(""));
      setConfirming(false);
    });
  }

  const bar = !ready ? null : plusActive ? (
    <div className="mb-3 space-y-2 text-sm" data-testid="chart-layouts">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="chart-layout" className="sr-only">
          Layout
        </label>
        <select
          id="chart-layout"
          className={cx(FIELD, "w-44")}
          value={selected}
          disabled={busy}
          onChange={(e) => open(e.target.value)}
        >
          <option value="">{layouts.length ? "Open a saved layout" : "No saved layouts yet"}</option>
          {layouts.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={buttonClass("secondary", "sm")}
          disabled={busy}
          aria-expanded={naming}
          onClick={() => {
            setConfirming(false);
            setDraft(selectedLayout?.name ?? "");
            setNaming((v) => !v);
          }}
        >
          Save layout
        </button>
        {selectedLayout && (
          <button type="button" className={buttonClass("danger", "sm")} disabled={busy} onClick={() => { setNaming(false); setConfirming(true); }}>
            Delete
          </button>
        )}
      </div>

      {naming && (
        <form onSubmit={save} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">Layout name</span>
            <input
              className={cx(FIELD, "w-56")}
              value={draft}
              maxLength={40}
              required
              autoFocus
              placeholder="For example, Swing set-up"
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button type="submit" className={buttonClass("primary", "sm")} disabled={busy || !draft.trim()}>
            {busy ? "Saving" : "Save"}
          </button>
          <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setNaming(false)}>
            Cancel
          </button>
          <p className="w-full text-xs text-muted">
            Saves the chart type, scale, timeframe and indicators with their settings, to open on any device. A name you already
            use is replaced. Up to 10 layouts.
          </p>
        </form>
      )}

      {confirming && selectedLayout && (
        <div className="flex flex-wrap items-center gap-2">
          <span>Delete &quot;{selectedLayout.name}&quot;? This cannot be undone.</span>
          <button type="button" className={buttonClass("danger", "sm")} disabled={busy} onClick={remove}>
            Delete layout
          </button>
          <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </div>
      )}

      <p aria-live="polite" className={cx("text-xs", status && !status.ok ? "text-down" : "text-muted")}>
        {status?.text}
      </p>
    </div>
  ) : (
    <p className="mb-3 text-xs text-muted" data-testid="chart-layouts-locked">
      Save chart layouts and open them on any device with Plus.
      {layouts.length > 0 && ` Your ${layouts.length === 1 ? "saved layout is" : `${layouts.length} saved layouts are`} kept.`}{" "}
      <Link prefetch={false} href="/plus?from=layouts" className={LINK}>
        See what Plus includes
      </Link>
    </p>
  );

  return (
    <>
      {bar}
      {!ready && fallback}
      <div ref={host} data-testid="chart-studio" />
    </>
  );
}
