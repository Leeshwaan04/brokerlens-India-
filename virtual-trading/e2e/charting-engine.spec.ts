import { expect, test } from "@playwright/test";
import path from "node:path";

/* eslint-disable @typescript-eslint/no-explicit-any -- page.evaluate code runs in the browser against an untyped global */
// The charting engine in a real browser with synthetic data (no market data, no app, no account).
// Covers what the paper app does not ship yet: the intraday timeframes, which only appear when an
// adapter supplies minute bars.
const pub = path.join(__dirname, "..", "public", "charting");

test("intraday timeframes appear only with a minute source, and roll up correctly", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("about:blank");
  await page.setContent(`<!doctype html><body style="width:900px"><div id="host"></div></body>`);
  await page.addScriptTag({ path: path.join(pub, "lightweight-charts.js") });
  await page.addScriptTag({ path: path.join(pub, "engine.js") });

  const summary = await page.evaluate(async () => {
    const C = (window as unknown as { BrokerLensCharting: any }).BrokerLensCharting;
    // Two synthetic sessions of 1-minute bars, 09:15 to 15:29 IST (UTC+5:30).
    const bars: any[] = [];
    for (const [date, base] of [["2026-10-26", 100], ["2026-10-27", 104]] as const) {
      const [y, m, d] = date.split("-").map(Number);
      const midnightIst = Date.UTC(y, m - 1, d) / 1000 - 19800;
      for (let min = 555; min < 930; min++) {
        const p = base + (min - 555) * 0.01;
        bars.push({ t: midnightIst + min * 60, o: p, h: p + 0.05, l: p - 0.05, c: p + 0.01, v: 10 });
      }
    }
    const host = document.getElementById("host")!;
    await C.mountStudio(host, { adapter: C.minuteBarAdapter({ symbol: "SYNTH", loadMinutes: async () => bars }), storagePrefix: "t_intraday" });
    return { chips: [...host.querySelectorAll('[aria-label="Timeframe"] .blc-chip')].map((b) => b.textContent) };
  });
  expect(summary.chips).toEqual(["1m", "3m", "5m", "15m", "30m", "1H", "4H", "1D", "1W", "1M"]);

  const host = page.locator("#host");
  await host.getByRole("button", { name: "15m", exact: true }).click();
  await expect(host.getByRole("button", { name: "15m", exact: true })).toHaveAttribute("aria-pressed", "true");
  // 375 minutes per session is 25 fifteen-minute bars, two sessions.
  await expect(host.locator(".blc-sr")).toContainText(/SYNTH 15m chart, \d+ bars from 2026-10-2[67]/);
  await host.getByRole("button", { name: "4H", exact: true }).click();
  // 4H: 09:15-13:15 and 13:15-close, so four bars over two sessions.
  await expect(host.locator(".blc-sr")).toContainText(/SYNTH 4H chart, 4 bars/);
  // The 1D range chip exists on intraday timeframes only.
  await expect(host.getByRole("group", { name: "Time range" }).getByRole("button", { name: "1D", exact: true })).toBeVisible();
  await host.getByRole("button", { name: "1D", exact: true }).first().click(); // timeframe 1D
  await expect(host.getByRole("group", { name: "Time range" }).getByRole("button", { name: "1D", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a daily-only source never offers intraday", async ({ page }) => {
  await page.goto("about:blank");
  await page.setContent(`<!doctype html><body style="width:900px"><div id="host"></div></body>`);
  await page.addScriptTag({ path: path.join(pub, "lightweight-charts.js") });
  await page.addScriptTag({ path: path.join(pub, "engine.js") });
  const chips = await page.evaluate(async () => {
    const C = (window as unknown as { BrokerLensCharting: any }).BrokerLensCharting;
    const bars: any[] = [];
    for (let i = 0; i < 60; i++) {
      const t = Date.UTC(2026, 8, 1 + i) / 1000;
      bars.push({ t, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 });
    }
    const host = document.getElementById("host")!;
    await C.mountStudio(host, { adapter: { symbol: "DAILYONLY", loadDaily: async () => bars }, storagePrefix: "t_daily" });
    return [...host.querySelectorAll('[aria-label="Timeframe"] .blc-chip')].map((b) => b.textContent);
  });
  expect(chips).toEqual(["1D", "1W", "1M"]);
});

test("every Plus indicator draws at once on daily, weekly and monthly bars; without plus.js there is no list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto("about:blank");
  await page.setContent(`<!doctype html><body style="width:1000px"><div id="free"></div><div id="host"></div></body>`);
  await page.addScriptTag({ path: path.join(pub, "lightweight-charts.js") });
  await page.addScriptTag({ path: path.join(pub, "engine.js") });
  await page.addScriptTag({ path: path.join(pub, "plus.js") });

  const ids = await page.evaluate(async () => {
    const C = (window as unknown as { BrokerLensCharting: any }).BrokerLensCharting;
    const P = (window as unknown as { BrokerLensChartingPlus: any }).BrokerLensChartingPlus;
    // About two and a half years of weekdays: a deterministic wave with volume.
    const bars: any[] = [];
    let day = Date.UTC(2024, 0, 1);
    let p = 500;
    while (bars.length < 600) {
      const wd = new Date(day).getUTCDay();
      if (wd !== 0 && wd !== 6) {
        const o = p;
        p = Math.max(50, p * (1 + Math.sin(bars.length / 9) * 0.012 + Math.cos(bars.length / 31) * 0.006));
        bars.push({ t: day / 1000 - 19800, o, h: Math.max(o, p) * 1.01, l: Math.min(o, p) * 0.99, c: p, v: 100000 + (bars.length % 17) * 5000 });
      }
      day += 86400000;
    }
    const adapter = (symbol: string) => ({ symbol, loadDaily: async () => bars });
    // The main site's way: no plus option at all.
    await C.mountStudio(document.getElementById("free")!, { adapter: adapter("FREE"), storagePrefix: "t_free" });
    await C.mountStudio(document.getElementById("host")!, { adapter: adapter("SYNTH"), storagePrefix: "t_plus", plus: { active: true, upgradeUrl: "/plus", module: P } });
    return P.PLUS_DEFS.map((d: any) => d.id);
  });
  expect(ids).toHaveLength(11);

  await expect(page.locator("#free").getByRole("button", { name: /More indicators/ })).toHaveCount(0);
  const host = page.locator("#host");
  // Turned on through the panel (this test page has no storage to preload settings into).
  await host.getByRole("button", { name: /More indicators/ }).click();
  for (const box of await host.getByRole("checkbox").all()) await box.check();
  await expect(host.getByRole("button", { name: /More indicators \(11\)/ })).toBeVisible();
  await host.getByRole("button", { name: /More indicators/ }).click();
  // Six oscillators, six panes of 110px under a 360px price pane.
  const h = (await host.locator(".blc-canvas").boundingBox())!.height;
  expect(h).toBeGreaterThan(360 + 6 * 100);
  for (const tf of ["1W", "1M", "1D"]) {
    await host.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: tf, exact: true }).click();
    await expect(host.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: tf, exact: true })).toHaveAttribute("aria-pressed", "true");
  }
  // Monthly bars are too few for some indicators: those say what they need instead of drawing nothing silently.
  await host.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "1M", exact: true }).click();
  await host.getByRole("button", { name: /More indicators/ }).click();
  await expect(host.getByText(/Needs \d+ bars; this timeframe has \d+\./).first()).toBeVisible();
  await host.getByRole("group", { name: "Time range" }).getByRole("button", { name: "All" }).click();
  expect(errors).toEqual([]);
});

test("a layout taken from one chart opens the same set-up in another", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("about:blank");
  await page.setContent(`<!doctype html><body style="width:1000px"><div id="a"></div><div id="b"></div></body>`);
  await page.addScriptTag({ path: path.join(pub, "lightweight-charts.js") });
  await page.addScriptTag({ path: path.join(pub, "engine.js") });
  await page.addScriptTag({ path: path.join(pub, "plus.js") });

  await page.evaluate(async () => {
    const w = window as unknown as { BrokerLensCharting: any; BrokerLensChartingPlus: any; handleA: any };
    const bars: any[] = [];
    for (let i = 0; i < 300; i++) {
      const p = 200 + Math.sin(i / 7) * 20 + i * 0.1;
      bars.push({ t: Date.UTC(2025, 0, 1) / 1000 + i * 86400 - 19800, o: p - 1, h: p + 2, l: p - 2, c: p, v: 1000 + i });
    }
    (window as any).bars = bars;
    w.handleA = await w.BrokerLensCharting.mountStudio(document.getElementById("a")!, {
      adapter: { symbol: "A", loadDaily: async () => bars },
      storagePrefix: "t_layout_a",
      plus: { active: true, upgradeUrl: "/plus", module: w.BrokerLensChartingPlus },
    });
  });

  const a = page.locator("#a");
  await a.getByRole("button", { name: "Line", exact: true }).click();
  await a.getByRole("button", { name: "Log", exact: true }).click();
  await a.getByRole("button", { name: "RSI 14", exact: true }).click();
  await a.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "1W", exact: true }).click();
  await a.getByRole("button", { name: /More indicators/ }).click();
  await a.getByRole("checkbox", { name: "MACD" }).check();
  await a.getByLabel("Fast").first().fill("8");
  await a.getByLabel("Fast").first().press("Enter");
  await a.getByLabel("Fast").first().blur();

  const layout = await page.evaluate(() => (window as any).handleA.layout());
  expect(layout).toMatchObject({ chartType: "line", logScale: true, timeframe: "W", indicators: { rsi: true, vol: true } });
  expect(layout.plus.macd).toEqual({ on: true, p: { fast: 8, slow: 26, signal: 9 } });

  // A second chart opened with that layout, plus one unknown field and one bad value that must be ignored.
  await page.evaluate(async (l) => {
    const w = window as unknown as { BrokerLensCharting: any; BrokerLensChartingPlus: any };
    await w.BrokerLensCharting.mountStudio(document.getElementById("b")!, {
      adapter: { symbol: "B", loadDaily: async () => (window as any).bars },
      storagePrefix: "t_layout_b",
      plus: { active: true, upgradeUrl: "/plus", module: w.BrokerLensChartingPlus },
      layout: { ...l, magnet: "yes", extra: { nested: true } },
    });
  }, layout);
  const b = page.locator("#b");
  await expect(b.getByRole("button", { name: "Line", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(b.getByRole("button", { name: "Log", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(b.getByRole("button", { name: "Magnet", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(b.getByRole("button", { name: "RSI 14", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(b.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "1W", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(b.getByRole("button", { name: /More indicators \(1\)/ })).toBeVisible();
  await b.getByRole("button", { name: /More indicators/ }).click();
  await expect(b.getByLabel("Fast").first()).toHaveValue("8");
  expect(errors).toEqual([]);
});
