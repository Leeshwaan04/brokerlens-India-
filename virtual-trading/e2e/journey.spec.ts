import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { E2E_USER, e2eTrialHash, sql } from "./db";

// One user's whole life in the app, in order: sign-up, onboarding, every
// kind of order, settlement against real session prices, the pages that
// read the results, paid-feature gating, reset, and deletion.
test.describe.configure({ mode: "serial" });

let page: Page;
const pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
});

test.afterAll(async () => {
  // Two messages come only from the development server and never from a
  // production build: its live-reload script failing to load mid-navigation,
  // and its error overlay fetching stack details (WebKit blocks that fetch).
  const real = pageErrors.filter((e) => !/hmr-client|__nextjs_original-stack-frames/.test(e));
  expect(real, `uncaught browser errors: ${real.join(" | ")}`).toEqual([]);
  await page.close();
});

async function accountId(): Promise<string> {
  const [row] = await sql<{ id: string }>(`select id from virtual_accounts where user_id = $1`, [E2E_USER]);
  return row.id;
}

async function settleEverythingDue() {
  // The real settlement code, for each session the user's open orders
  // target, run as its own process (scripts/settle-session.mts).
  const settlePendingOrders = async (d: string) =>
    execFileSync("npx", ["tsx", "scripts/settle-session.mts", d], { cwd: join(__dirname, ".."), env: process.env, stdio: "pipe" });
  for (let i = 0; i < 3; i++) {
    const due = await sql<{ d: string }>(
      `select distinct to_char(target_trade_date, 'YYYY-MM-DD') d from orders o join virtual_accounts a on a.id = o.account_id
       where a.user_id = $1 and o.status = 'PENDING' order by 1`,
      [E2E_USER],
    );
    if (due.length === 0) return;
    for (const { d } of due) await settlePendingOrders(d);
  }
}

test("a new user is sent to onboarding and starts with ₹10 lakh", async () => {
  // A new visitor arriving on a stock (a "Practise this" link) goes through
  // onboarding and comes back to that stock, not to the dashboard.
  await page.goto("/trade?symbol=TCS");
  await expect(page).toHaveURL(/\/onboarding\/broker\?next=%2Ftrade%3Fsymbol%3DTCS/);
  await expect(page.getByRole("heading", { name: "Choose a broker to practise with" })).toBeVisible();
  await page.locator('input[name="brokerId"][value="zerodha"]').check();
  await page.getByRole("button", { name: /Start with ₹10,00,000/ }).click();
  await expect(page).toHaveURL(/\/trade\?symbol=TCS/);
  await expect(page.getByRole("heading", { name: "TCS", exact: true })).toBeVisible();
  await page.goto("/dashboard");
  await expect(page.getByText("₹10,00,000.00").first()).toBeVisible();
  // Every new account starts with a free 7-day Plus trial, and the dashboard says so.
  const [trial] = await sql<{ days: string }>(`select extract(epoch from plus_until - now()) / 86400 days from users where id = $1`, [E2E_USER]);
  expect(Number(trial.days)).toBeGreaterThan(6.9);
  expect(Number(trial.days)).toBeLessThanOrEqual(7);
  await expect(page.getByText(/Your free Plus trial runs until/)).toBeVisible();
  // The trial is claimed for the address, kept as a one-way code, never the address itself.
  expect(await sql(`select user_id from trial_claims where email_hash = $1`, [e2eTrialHash()])).toEqual([{ user_id: E2E_USER }]);
  const [ev] = await sql<{ n: string }>(
    `select count(*) n from events where name = 'onboarding_completed' and account_id = $1`,
    [await accountId()],
  );
  expect(Number(ev.n)).toBe(1);
});

test("the trade screen shows the quote, chart, market watch and order window", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  await expect(page.getByRole("heading", { name: "RELIANCE", exact: true })).toBeVisible();
  for (const label of ["Open", "High", "Low", "Prev. close", "Volume"]) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  // The interactive studio replaces the plain closes chart once it loads.
  await expect(page.locator('[data-testid="chart-studio"] .blc-canvas').or(page.getByText(/Closes, last \d+ sessions/))).toBeVisible();
  await expect(page.getByText("Order window").first()).toBeVisible();
  await expect(page.getByText(/Session:|Practice market|Oct|Nov|Dec|Jan/).first()).toBeVisible();
});

test("the chart studio: types, indicators and timeframes work, and nothing after the practice date is drawn", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  const studio = page.locator('[data-testid="chart-studio"]');
  await expect(studio.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  const group = (name: string) => studio.getByRole("group", { name });
  // Daily bars only here: this app has no licensed intraday source, so no intraday chips are offered.
  for (const tf of ["1m", "5m", "15m", "1H", "4H"]) await expect(group("Timeframe").getByRole("button", { name: tf, exact: true })).toHaveCount(0);
  for (const tf of ["1D", "1W", "1M"]) await expect(group("Timeframe").getByRole("button", { name: tf, exact: true })).toBeVisible();

  await group("Chart type").getByRole("button", { name: "Heikin-Ashi" }).click();
  await expect(group("Chart type").getByRole("button", { name: "Heikin-Ashi" })).toHaveAttribute("aria-pressed", "true");
  await group("Chart type").getByRole("button", { name: "Baseline" }).click();
  await group("Indicators").getByRole("button", { name: "Bollinger" }).click();
  await expect(group("Indicators").getByRole("button", { name: "Bollinger" })).toHaveAttribute("aria-pressed", "true");
  await group("Timeframe").getByRole("button", { name: "1W", exact: true }).click();
  await expect(group("Timeframe").getByRole("button", { name: "1W", exact: true })).toHaveAttribute("aria-pressed", "true");

  // The text summary and data table exist for screen readers, and the last bar is on or before the practice date.
  const summary = await studio.locator(".blc-sr").textContent();
  expect(summary).toMatch(/RELIANCE .* chart, \d+ bars from \d{4}-\d{2}-\d{2} to (\d{4}-\d{2}-\d{2})/);
  const last = /to (\d{4}-\d{2}-\d{2})/.exec(summary ?? "")![1];
  const [{ d }] = await sql<{ d: string }>(`select to_char(max(trade_date), 'YYYY-MM-DD') d from price_history where symbol = 'RELIANCE'`);
  expect(last <= d).toBe(true);
  await studio.getByText("Show recent prices as a table").click();
  await expect(studio.locator(".blc-table table tr").nth(1)).toBeVisible();

  // An indicator that needs more bars than this timeframe has is shown as unavailable, not silently dropped.
  const boll = group("Indicators").getByRole("button", { name: "Bollinger" });
  const weeklyBars = Number(/(\d+) bars/.exec(summary ?? "")![1]);
  if (weeklyBars < 20) await expect(boll).toBeDisabled();
  await group("Timeframe").getByRole("button", { name: "1D", exact: true }).click();
  await expect(boll).toBeEnabled();

  // Saved settings survive a reload.
  await page.reload();
  await expect(studio.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  await expect(group("Indicators").getByRole("button", { name: "Bollinger" })).toHaveAttribute("aria-pressed", "true");
  await expect(group("Chart type").getByRole("button", { name: "Baseline" })).toHaveAttribute("aria-pressed", "true");
});

test("the Plus indicators work during the trial and lock when it ends", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  const studio = page.locator('[data-testid="chart-studio"]');
  const canvas = studio.locator(".blc-canvas");
  await expect(canvas.locator("canvas").first()).toBeVisible({ timeout: 15_000 });
  const baseHeight = (await canvas.boundingBox())!.height;

  const more = studio.getByRole("button", { name: /More indicators/ });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  const panel = studio.getByRole("region", { name: "More indicators" });
  await expect(panel.getByText(/come with BrokerLens Plus/)).toHaveCount(0);

  // An oscillator gets its own pane below the price, so the chart grows instead of squeezing the price.
  await panel.getByRole("checkbox", { name: "MACD" }).check();
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(baseHeight + 80);
  await expect(more).toContainText("More indicators (1)");

  // Settings are checked as they are typed: a contradiction is explained, not applied.
  const fast = panel.getByRole("spinbutton", { name: "Fast" });
  await fast.fill("30");
  await fast.press("Enter");
  await expect(panel.getByText("Fast must be shorter than slow.")).toBeVisible();
  await fast.fill("8");
  await fast.press("Enter");
  await expect(panel.getByText("Fast must be shorter than slow.")).toHaveCount(0);

  // Overlays and levels draw without errors (page errors fail the whole file).
  for (const name of ["Supertrend", "Ichimoku cloud", "Pivot points", "Fibonacci retracement", "Stochastic", "ADX and DMI"]) {
    await panel.getByRole("checkbox", { name }).check();
  }
  await expect(more).toContainText("More indicators (7)");

  // The choices and settings are kept on this device.
  await page.reload();
  await expect(canvas.locator("canvas").first()).toBeVisible({ timeout: 15_000 });
  await studio.getByRole("button", { name: /More indicators/ }).click();
  await expect(panel.getByRole("checkbox", { name: "MACD" })).toBeChecked();
  await expect(panel.getByRole("spinbutton", { name: "Fast" })).toHaveValue("8");

  // When the trial ends, the list stays visible but locked, with a way to Plus; the free chart is unchanged.
  await sql(`update users set plus_until = now() - interval '1 minute' where id = $1`, [E2E_USER]);
  await page.reload();
  await expect(canvas.locator("canvas").first()).toBeVisible({ timeout: 15_000 });
  await studio.getByRole("button", { name: /More indicators/ }).click();
  await expect(panel.getByText(/come with BrokerLens Plus/)).toBeVisible();
  await expect(panel.getByRole("link", { name: "See what Plus includes" })).toHaveAttribute("href", "/plus?from=chart");
  await expect(panel.getByRole("checkbox", { name: "MACD" })).toBeDisabled();
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBeLessThan(baseHeight + 20);
  await expect(studio.getByRole("group", { name: "Indicators" }).getByRole("button", { name: "Bollinger" })).toBeEnabled();
});

test("Plus chart layouts are saved by name, open on another device, and lock when Plus ends", async ({ browser }) => {
  await sql(`update users set plus_until = now() + interval '7 days' where id = $1`, [E2E_USER]);
  await page.goto("/trade?symbol=RELIANCE");
  const studio = page.locator('[data-testid="chart-studio"]');
  await expect(studio.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  const bar = page.getByTestId("chart-layouts");
  const picker = bar.getByLabel("Layout", { exact: true });
  await expect(picker.locator("option")).toHaveText(["No saved layouts yet"]);

  // This device still has the seven Plus indicators from the test above; add a chart type and save it all.
  await studio.getByRole("button", { name: "Line", exact: true }).click();
  await bar.getByRole("button", { name: "Save layout" }).click();
  await bar.getByLabel("Layout name").fill("  Swing   set-up ");
  await bar.getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar.getByText('Saved "Swing set-up".')).toBeVisible();
  await expect(picker.locator("option:checked")).toHaveText("Swing set-up");

  // Another device: nothing saved in its browser, so it starts on the plain chart, then opens the layout.
  const other = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p2 = await other.newPage();
  const errors2: string[] = [];
  p2.on("pageerror", (e) => errors2.push(e.message));
  await p2.goto("/trade?symbol=TCS");
  const studio2 = p2.locator('[data-testid="chart-studio"]');
  await expect(studio2.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  await expect(studio2.getByRole("button", { name: "Candles", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(studio2.getByRole("button", { name: /More indicators/ })).toHaveText(/More indicators(?! \()/);
  const bar2 = p2.getByTestId("chart-layouts");
  await bar2.getByLabel("Layout", { exact: true }).selectOption({ label: "Swing set-up" });
  await expect(bar2.getByText('Opened "Swing set-up".')).toBeVisible();
  await expect(studio2.getByRole("button", { name: "Line", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(studio2.getByRole("button", { name: /More indicators \(7\)/ })).toBeVisible();
  await studio2.getByRole("button", { name: /More indicators/ }).click();
  await expect(studio2.getByRole("spinbutton", { name: "Fast" })).toHaveValue("8");
  // An opened layout becomes that device's chart.
  await p2.reload();
  await expect(studio2.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  await expect(studio2.getByRole("button", { name: "Line", exact: true })).toHaveAttribute("aria-pressed", "true");

  // The same name in another case replaces it; a second name adds one; deleting asks first.
  await studio2.getByRole("button", { name: "Area", exact: true }).click();
  await bar2.getByRole("button", { name: "Save layout" }).click();
  await bar2.getByLabel("Layout name").fill("SWING SET-UP");
  await bar2.getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar2.getByText('Updated "SWING SET-UP".')).toBeVisible();
  await bar2.getByRole("button", { name: "Save layout" }).click();
  await bar2.getByLabel("Layout name").fill("Weekly");
  await bar2.getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar2.getByLabel("Layout", { exact: true }).locator("option")).toHaveText(["Open a saved layout", "SWING SET-UP", "Weekly"]);
  await bar2.getByLabel("Layout", { exact: true }).selectOption({ label: "SWING SET-UP" });
  await bar2.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(bar2.getByText(/Delete .SWING SET-UP.\? This cannot be undone\./)).toBeVisible();
  await bar2.getByRole("button", { name: "Delete layout" }).click();
  await expect(bar2.getByText("Layout deleted.")).toBeVisible();
  await expect(bar2.getByLabel("Layout", { exact: true }).locator("option")).toHaveText(["Open a saved layout", "Weekly"]);
  expect(errors2).toEqual([]);
  await other.close();

  // When Plus ends, saving and opening lock; what was saved is kept.
  await sql(`update users set plus_until = now() - interval '1 minute' where id = $1`, [E2E_USER]);
  await page.reload();
  await expect(studio.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("chart-layouts")).toHaveCount(0);
  const locked = page.getByTestId("chart-layouts-locked");
  await expect(locked).toContainText("Your saved layout is kept.");
  await expect(locked.getByRole("link", { name: "See what Plus includes" })).toHaveAttribute("href", "/plus?from=layouts");
  const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from chart_layouts where user_id = $1`, [E2E_USER]);
  expect(n).toBe(1);
});

test("saving layouts is enforced on the server, and what is stored is cleaned", async () => {
  const OTHER = "user_e2e_layout_other";
  await sql(`update users set plus_until = now() + interval '7 days' where id = $1`, [E2E_USER]);
  await page.goto("/trade?symbol=RELIANCE");
  const studio = page.locator('[data-testid="chart-studio"]');
  await expect(studio.locator(".blc-canvas canvas").first()).toBeVisible({ timeout: 15_000 });
  const bar = page.getByTestId("chart-layouts");
  const picker = bar.getByLabel("Layout", { exact: true });
  const save = async (name: string) => {
    await bar.getByRole("button", { name: "Save layout" }).click();
    await bar.getByLabel("Layout name").fill(name);
    await bar.getByRole("button", { name: "Save", exact: true }).click();
  };

  // A name carrying markup and a text-direction override is stored and shown as plain text.
  await save("<img src=x onerror=window.__xss=1>\u202Ex");
  const shown = "<img src=x onerror=window.__xss=1>x";
  await expect(bar.getByText(`Saved "${shown}".`)).toBeVisible();
  expect(await sql(`select name from chart_layouts where user_id = $1 and name like '<img%'`, [E2E_USER])).toEqual([{ name: shown }]);
  await expect(picker.locator("option:checked")).toHaveText(shown);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  // Settings that are not a real chart set-up (sent by a tampered page) are cleaned before they are stored.
  await page.evaluate(() => {
    type Engine = { mountStudio: (...a: unknown[]) => Promise<Record<string, unknown>> };
    const w = window as unknown as { BrokerLensCharting: Engine };
    // The engine's exports are read-only, so the tampered page swaps the whole object.
    const real = w.BrokerLensCharting;
    w.BrokerLensCharting = { ...real, mountStudio: async (...args: unknown[]) => {
      const handle = await real.mountStudio(...args);
      return {
        ...handle,
        layout: () => ({
          chartType: "<script>", logScale: "yes", timeframe: "5m", indicators: { rsi: 1, evil: true },
          plus: { macd: { on: true, p: { fast: 1e9, signal: 9 } }, "../x": { on: true } }, extra: "x".repeat(200_000),
        }),
      };
    } };
  });
  await picker.selectOption({ label: "Weekly" }); // opening a layout re-mounts the chart through the tampered code
  await expect(bar.getByText('Opened "Weekly".')).toBeVisible();
  await save("Cleaned");
  await expect(bar.getByText('Saved "Cleaned".')).toBeVisible();
  const [stored] = await sql<{ prefs: unknown }>(`select prefs from chart_layouts where user_id = $1 and name = 'Cleaned'`, [E2E_USER]);
  expect(stored.prefs).toEqual({
    chartType: "candles", logScale: false, magnet: false, timeframe: "D",
    indicators: { sma: false, ema20: false, ema: false, bb: false, rsi: false, zones: false, vol: true },
    plus: { macd: { on: true, p: { signal: 9 } } },
  });

  // The server decides who may save: Plus ending while the page is open is enforced.
  await sql(`update users set plus_until = now() - interval '1 minute' where id = $1`, [E2E_USER]);
  await save("After Plus ended");
  await expect(bar.getByText("Saving layouts is part of Plus.")).toBeVisible();
  expect(await sql(`select 1 from chart_layouts where user_id = $1 and name = 'After Plus ended'`, [E2E_USER])).toHaveLength(0);

  // Deleting checks the owner on the server: a layout that is not yours is not deleted, even by its id.
  try {
    await sql(`insert into users (id, email) values ($1, 'layout-other@example.test') on conflict do nothing`, [OTHER]);
    await picker.selectOption({ label: "Cleaned" });
    await expect(bar.getByText('Opened "Cleaned".')).toBeVisible();
    await sql(`update chart_layouts set user_id = $2 where user_id = $1 and name = 'Cleaned'`, [E2E_USER, OTHER]);
    await bar.getByRole("button", { name: "Delete", exact: true }).click();
    await bar.getByRole("button", { name: "Delete layout" }).click();
    await expect(bar.getByText("That layout was not found.")).toBeVisible();
    expect(await sql(`select 1 from chart_layouts where user_id = $1 and name = 'Cleaned'`, [OTHER])).toHaveLength(1);
  } finally {
    await sql(`delete from chart_layouts where user_id = $1`, [OTHER]);
    await sql(`delete from users where id = $1`, [OTHER]);
  }
});

test("the history API needs a session and refuses bad symbols", async ({ request }) => {
  const ok = await request.get("/api/history/RELIANCE");
  expect(ok.status()).toBe(200);
  const body = await ok.json();
  expect(body.d.length).toBeGreaterThan(20);
  expect(body.d.length).toBe(body.c.length);
  expect(Array.isArray(body.unadjusted)).toBe(true);
  expect(Array.isArray(body.actions)).toBe(true);
  for (const bad of ["..%2Fetc", "NOPE_NOT_A_STOCK", "A%27%3B--", "X".repeat(30)]) {
    expect([400, 404]).toContain((await request.get(`/api/history/${bad}`)).status());
  }
});

test("a delivery market buy is placed and listed as open", async () => {
  await page.locator("#qty").fill("10");
  await expect(page.getByText(/fills at (the|today.s) .*(open|close)/i).first()).toBeVisible();
  await page.getByRole("button", { name: "Place buy order" }).click();
  await expect(page.getByText(/Market buy order for 10 RELIANCE placed/)).toBeVisible();
  const rows = await sql(`select * from orders where account_id = $1`, [await accountId()]);
  expect(rows).toHaveLength(1);
});

test("an out-of-band limit price is refused in the window, then a GTT limit is placed", async () => {
  await page.getByRole("radio", { name: "Limit" }).click();
  await page.locator("#price").fill("1");
  await expect(page.getByText(/Keep the limit price within 20%/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Place buy order" })).toBeDisabled();
  const closeText = (await page.getByText(/Last close ₹/).first().textContent()) ?? "";
  const close = Number(closeText.replace(/[^\d.]/g, ""));
  await page.locator("#price").fill((close * 0.95).toFixed(2));
  await page.locator("#qty").fill("5");
  await page.getByLabel("GTT, up to 1 year").check();
  await page.getByRole("button", { name: "Place buy order" }).click();
  await expect(page.getByText(/Limit buy order for 5 RELIANCE placed/)).toBeVisible();
});

test("an intraday order with a stop-loss and target is placed", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  await page.getByRole("radio", { name: "Intraday (MIS)" }).click();
  await page.getByRole("radio", { name: "Limit" }).click();
  const closeText = (await page.getByText(/Last close ₹/).first().textContent()) ?? "";
  const close = Number(closeText.replace(/[^\d.]/g, ""));
  await page.locator("#price").fill(close.toFixed(2));
  await page.locator("#qty").fill("20");
  await page.locator("#mis-stop").fill((close * 0.97).toFixed(2));
  await page.locator("#mis-target").fill((close * 1.03).toFixed(2));
  await expect(page.getByText(/^Intraday: /)).toBeVisible();
  await expect(page.getByText(/Margin blocked/)).toBeVisible();
  await page.getByRole("button", { name: "Place buy order" }).click();
  await expect(page.getByText(/Intraday Limit buy order for 20 RELIANCE placed/)).toBeVisible();
  const [mis] = await sql<{ n: string }>(`select count(*) n from orders where account_id = $1 and product = 'MIS'`, [await accountId()]);
  expect(Number(mis.n)).toBe(1);
});

test("keyboard shortcuts switch side and move through the market watch", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  // The shortcuts register when the page hydrates, which can be a moment after
  // the load event: press again until they take, rather than guess a delay.
  await expect(async () => {
    await page.keyboard.press("s");
    await expect(page).toHaveURL(/side=SELL/, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(async () => {
    await page.keyboard.press("ArrowDown");
    await expect(page).not.toHaveURL(/symbol=RELIANCE/, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});

test("the watchlist toggles", async () => {
  await page.goto("/trade?symbol=RELIANCE");
  await page.getByRole("button", { name: /Watch$/ }).click();
  await expect(page.getByRole("button", { name: /Watching/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Watchlist" })).toBeVisible();
});

test("settlement fills orders against real session prices and every page agrees", async () => {
  await settleEverythingDue();
  const rows = await sql<{ status: string; product: string; order_type: string }>(
    `select status, product, order_type from orders where account_id = $1`,
    [await accountId()],
  );
  expect(rows.length).toBe(3);
  // The delivery market buy always fills; the others fill or end by their own rules.
  expect(rows.find((r) => r.product === "CNC" && r.order_type === "MARKET")?.status).toBe("FILLED");
  expect(rows.every((r) => ["FILLED", "CANCELLED", "PENDING"].includes(r.status))).toBe(true);

  await page.goto("/orders");
  await expect(page.getByRole("heading", { name: "Orders", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How fills work" })).toBeVisible();
  await expect(page.getByText(/Filled/).first()).toBeVisible();

  await page.goto("/portfolio");
  await expect(page.getByText("RELIANCE").first()).toBeVisible();

  await page.goto("/dashboard");
  await expect(page.getByText(/Charges paid/i).first()).toBeVisible();
});

test("the cost replay ranks brokers and switching broker is confirmed", async () => {
  await page.goto("/costs");
  await expect(page.getByRole("heading", { name: "Broker cost replay", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Practise with" }).first().click();
  await expect(page.getByText(/You are now practising with/).first()).toBeVisible();
});

test("Plus is offered, and its statement is gated until bought", async () => {
  await page.goto("/plus");
  await expect(page.getByRole("heading", { name: "BrokerLens Plus", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay for Plus, 1 month" })).toBeVisible();
  await expect(page.getByText(/Test mode: no real money moves/).first()).toBeVisible();
  await page.goto("/api/reports/statement");
  await expect(page).toHaveURL(/\/plus\?from=statement/);
});

test("the admin page does not exist for a normal user", async () => {
  const res = await page.goto("/admin");
  expect(res?.status()).toBe(404);
});

test("all core screens fit a phone without sideways scrolling and show bottom mobile tabs", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/dashboard", "/trade?symbol=RELIANCE", "/portfolio", "/orders", "/costs", "/plus", "/account"]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(0);
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
  }
  await page.goto("/trade?symbol=RELIANCE");
  await expect(page.getByText("Order window").first()).toBeVisible();
  await expect(page.getByText("Price stats & history")).toBeVisible();

  // At tablet width (768px), MobileTabBar is hidden and MobileTradeDock must rest flush on the bottom edge.
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();
  const dockBox = await page.getByTestId("mobile-trade-dock").boundingBox();
  expect(dockBox).not.toBeNull();
  expect(Math.abs(dockBox!.y + dockBox!.height - 1024)).toBeLessThanOrEqual(2);

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("the header fits tablets and laptops, and phones still show the practice date", async () => {
  test.setTimeout(180_000); // eight page loads at four widths; slow late in a full WebKit run
  for (const width of [768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/dashboard", "/trade?symbol=RELIANCE"]) {
      await page.goto(path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow on ${path} at ${width}px`).toBeLessThanOrEqual(0);
      // Account must be fully on screen, not pushed off the right edge by the nav.
      const account = await page.getByRole("banner").getByRole("link", { name: "Account" }).boundingBox();
      expect(account, `Account link at ${width}px`).not.toBeNull();
      expect(account!.x + account!.width).toBeLessThanOrEqual(width);
      // And every one of the six links is fully showing, none scrolled out of the nav.
      const nav = page.getByRole("navigation", { name: "Main" });
      const box = (await nav.boundingBox())!;
      for (const link of await nav.getByRole("link").all()) {
        const l = (await link.boundingBox())!;
        expect(l.x, `${await link.textContent()} at ${width}px`).toBeGreaterThanOrEqual(box.x - 1);
        expect(l.x + l.width, `${await link.textContent()} at ${width}px`).toBeLessThanOrEqual(box.x + box.width + 1);
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  const phoneDate = page.getByTestId("market-context");
  await expect(phoneDate).toBeVisible();
  await expect(phoneDate).toContainText(/\d{1,2} [A-Z][a-z]{2} 20\d\d/);
  await expect(page.getByRole("link", { name: "Your performance, score and Nifty 50 comparison" })).toBeVisible();
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("the app installs from the browser: Android button, iPhone steps, offline screen when installed", async ({ browser }) => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
  const errors: string[] = [];

  // Android: Chrome offers the install; the card's button opens that dialog.
  const android = await browser.newContext({ ...phone, userAgent: ANDROID });
  const a = await android.newPage();
  a.on("pageerror", (e) => errors.push(e.message));
  await a.goto("/dashboard");
  await expect(a.getByRole("heading", { name: "Your portfolio" })).toBeVisible();
  await a.evaluate(() => {
    const offer = new Event("beforeinstallprompt") as Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
    offer.prompt = async () => { (window as unknown as { prompted: boolean }).prompted = true; };
    offer.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(offer);
  });
  const card = a.getByTestId("install-card");
  await card.getByRole("button", { name: "Install" }).click();
  expect(await a.evaluate(() => (window as unknown as { prompted?: boolean }).prompted)).toBe(true);
  await expect(card).toHaveCount(0); // the offer is used up
  await a.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect
    .poll(async () => (await sql(`select count(*)::int n from events where name = 'app_installed' and account_id = $1 and props->>'platform' = 'android'`, [await accountId()]))[0].n)
    .toBe(1);
  // Repeating the signal does not add rows: the server counts once a day.
  // Wait for the server's answer to the repeat, so the count below is after it.
  const repeat = a.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
  await a.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await repeat;
  expect((await sql(`select count(*)::int n from events where name = 'app_installed' and account_id = $1`, [await accountId()]))[0].n).toBe(1);
  await android.close();

  // iPhone: Safari never offers an install, so the card explains the steps, and "Not now" sticks.
  const iphone = await browser.newContext({ ...phone, userAgent: IPHONE });
  const i = await iphone.newPage();
  i.on("pageerror", (e) => errors.push(e.message));
  await i.goto("/dashboard");
  const icard = i.getByTestId("install-card");
  await icard.getByRole("button", { name: "Show me how" }).click();
  await expect(icard.getByText(/Tap Share .*, then Add to Home Screen/)).toBeVisible();
  await icard.getByRole("button", { name: "Not now" }).click();
  await expect(icard).toHaveCount(0);
  await i.reload();
  await expect(i.getByRole("heading", { name: "Your portfolio" })).toBeVisible();
  await expect(i.getByTestId("install-card")).toHaveCount(0);
  // The Account page always has the steps, for later.
  await i.goto("/account");
  const section = i.getByTestId("install-section");
  await expect(section).toContainText("iPhone and iPad:");
  await expect(section).toContainText("Android:");
  await iphone.close();

  // Running installed: the offline worker registers, the open is counted once, and a dropped connection shows the offline screen.
  const installed = await browser.newContext({ ...phone, userAgent: IPHONE });
  await installed.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const app = await installed.newPage();
  app.on("pageerror", (e) => errors.push(e.message));
  await app.goto("/dashboard");
  await expect(app.getByTestId("install-card")).toHaveCount(0);
  await expect.poll(() => app.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()?.then((r) => r?.active)))).toBe(true);
  await expect
    .poll(async () => (await sql(`select count(*)::int n from events where name = 'app_opened' and account_id = $1`, [await accountId()]))[0].n)
    .toBe(1);
  // Clearing this device's own note and opening again still counts once (the server caps it).
  await app.evaluate(() => localStorage.clear());
  const reopened = app.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
  await app.reload(); // controlled by the worker from here
  await expect(app.getByRole("heading", { name: "Your portfolio" })).toBeVisible();
  await reopened; // the open was reported again, and the server still counts it once
  expect((await sql(`select count(*)::int n from events where name = 'app_opened' and account_id = $1`, [await accountId()]))[0].n).toBe(1);
  await installed.setOffline(true);
  await app.goto("/portfolio").catch(() => undefined);
  await expect(app.getByRole("heading", { name: "You are offline" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Try again" })).toBeVisible();
  // Back online, the screen reloads on its own into the page that was asked for.
  await installed.setOffline(false);
  await expect(app.getByRole("heading", { name: "You are offline" })).toHaveCount(0);
  await expect(app).toHaveURL(/\/portfolio$/);
  await app.goto("/account");
  await expect(app.getByTestId("install-section")).toContainText("You are using the installed app.");
  // After all those pages, the worker has stored the offline screen and its icon, and nothing private.
  const stored = await app.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) out.push(`${name} ${new URL(req.url).pathname}`);
    return out.sort();
  });
  expect(stored).toEqual(["offline-v2 /icons/icon-192.png", "offline-v2 /offline.html"]);
  await installed.close();
  // The dev server's live-reload client can fail to load a chunk while this
  // test has the device offline (seen in WebKit); production has no such client.
  expect(errors.filter((e) => !/hmr-client/.test(e))).toEqual([]);
});

test("starting over clears trades and restores the cash", async () => {
  await page.goto("/account");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Reset portfolio" }) });
  await form.locator('input[name="confirm"]').fill("RESET");
  await form.getByRole("button", { name: "Reset portfolio" }).click();
  await expect.poll(async () => (await sql(`select 1 from orders where account_id = $1`, [await accountId()])).length).toBe(0);
  // Let the reset finish (it ends on the dashboard) before moving on: leaving
  // mid-request aborts it, which WebKit reports as a page error.
  await expect(page).toHaveURL(/\/dashboard/);
  const [acct] = await sql<{ cash: string }>(`select cash_balance cash from virtual_accounts where user_id = $1`, [E2E_USER]);
  expect(Number(acct.cash)).toBe(1_000_000);
});

test("deleting the account removes the user and everything tied to them", async () => {
  await page.goto("/account");
  const form = page.locator("form", { has: page.getByRole("button", { name: "Delete my account" }) });
  await form.locator('input[name="confirm"]').fill("DELETE");
  await form.getByRole("button", { name: "Delete my account" }).click();
  await expect.poll(async () => (await sql(`select 1 from users where id = $1`, [E2E_USER])).length).toBe(0);
  expect(await sql(`select 1 from virtual_accounts where user_id = $1`, [E2E_USER])).toHaveLength(0);
  expect(await sql(`select 1 from chart_layouts where user_id = $1`, [E2E_USER])).toHaveLength(0);
  // The trial claim stays, linked to no account.
  expect(await sql(`select user_id from trial_claims where email_hash = $1`, [e2eTrialHash()])).toEqual([{ user_id: null }]);
  // Local sign-in keeps the same person signed in, so the redirect home after
  // deleting carries on to onboarding. Let it finish: starting the next step
  // mid-redirect aborts a request, which WebKit reports as a page error.
  await expect(page).toHaveURL(/\/onboarding\/broker/);
});

test("signing up again with the same address does not start another free trial", async () => {
  // The deletion above ends on onboarding (local sign-in keeps the person signed in).
  await expect(page).toHaveURL(/\/onboarding\/broker/);
  await expect(page.getByRole("heading", { name: "Choose a broker to practise with" })).toBeVisible();
  await page.locator('input[name="brokerId"][value="zerodha"]').check();
  await page.getByRole("button", { name: /Start with ₹10,00,000/ }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByText("₹10,00,000.00").first()).toBeVisible();
  const [user] = await sql<{ plus_until: Date | null }>(`select plus_until from users where id = $1`, [E2E_USER]);
  expect(user.plus_until).toBeNull();
  await expect(page.getByText(/Your free Plus trial runs until/)).toHaveCount(0);
});
