// applyCorporateActionsFor against the LOCAL database, with made-up symbols on
// far-future dates so no real data is touched. Skipped unless DATABASE_URL is
// a local database (loaded from .env.local).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";

try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  /* no .env.local: the suite skips */
}
const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const USER = "user_ca_unit";
const PREV = "2031-01-06";
const DAY = "2031-01-07";
const SYMS = { split: "ZZCASPLIT", crash: "ZZCACRASH", calm: "ZZCACALM", gap: "ZZCAGAP" };

describe.skipIf(!local)("applyCorporateActionsFor (local database)", () => {
  let client: pg.Client;
  let accountId = "";
  let apply: typeof import("./corporate-actions").applyCorporateActionsFor;
  const q = (text: string, params: unknown[] = []) => client.query(text, params);

  async function cleanup() {
    const syms = Object.values(SYMS);
    await q(`delete from corporate_action_events where symbol = any($1)`, [syms]);
    await q(`delete from orders where symbol = any($1)`, [syms]);
    await q(`delete from holdings where symbol = any($1)`, [syms]);
    await q(`delete from daily_prices where symbol = any($1)`, [syms]);
    await q(`delete from virtual_accounts where user_id = $1`, [USER]);
    await q(`delete from users where id = $1`, [USER]);
    await q(`delete from stock_universe where symbol = any($1)`, [syms]);
  }

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await cleanup();
    for (const s of Object.values(SYMS)) await q(`insert into stock_universe (symbol, name) values ($1, $1)`, [s]);
    const price = (s: string, d: string, o: number, c: number) =>
      q(`insert into daily_prices (symbol, trade_date, open, high, low, close, prev_close) values ($1,$2,$3,$4,$5,$6,$6)`, [s, d, o, Math.max(o, c), Math.min(o, c), c]);
    await price(SYMS.split, PREV, 1000, 1000);
    await price(SYMS.split, DAY, 502, 505); // 1:1 bonus: opens at about half
    await price(SYMS.crash, PREV, 300, 300);
    await price(SYMS.crash, DAY, 205, 200); // a 33% fall: a 1:2 bonus or a crash, cannot tell
    await price(SYMS.calm, PREV, 100, 100);
    await price(SYMS.calm, DAY, 101, 102);
    await price(SYMS.gap, "2030-12-30", 800, 800); // sat out a week, then a 1:4 split
    await price(SYMS.gap, DAY, 201, 199);
    await q(`insert into users (id, email) values ($1, 'ca-unit@example.test')`, [USER]);
    accountId = (await q(`insert into virtual_accounts (user_id, broker_id, cash_balance, starting_balance) values ($1, 'zerodha', 100000, 1000000) returning id`, [USER])).rows[0].id;
    await q(`insert into holdings (account_id, symbol, qty, avg_cost) values ($1,$2,10,950), ($1,$3,4,310), ($1,$4,3,790)`, [accountId, SYMS.split, SYMS.crash, SYMS.gap]);
    await q(`insert into orders (account_id, symbol, side, qty, status, target_trade_date) values ($1,$2,'SELL',5,'PENDING',$3), ($1,$4,'SELL',1,'PENDING',$3)`, [accountId, SYMS.split, DAY, SYMS.crash]);
    ({ applyCorporateActionsFor: apply } = await import("./corporate-actions"));
  });
  afterAll(async () => {
    await cleanup();
    await client.end();
  });

  it("applies a 1:1 bonus to holdings (same total cost) and cancels that stock's pending orders", async () => {
    const r = await apply(DAY);
    expect(r.applied.map((a) => [a.symbol, a.ratio]).sort()).toEqual([[SYMS.split, "2:1"], [SYMS.gap, "4:1"]].sort());
    const h = (await q(`select symbol, qty, avg_cost::float8 c from holdings where account_id = $1 order by symbol`, [accountId])).rows;
    const by = Object.fromEntries(h.map((x) => [x.symbol, x]));
    expect(by[SYMS.split]).toMatchObject({ qty: 20 });
    expect(by[SYMS.split].qty * by[SYMS.split].c).toBeCloseTo(10 * 950, 6);
    expect(by[SYMS.gap]).toMatchObject({ qty: 12 }); // across the gap, still a clean 4:1
    const o = (await q(`select symbol, status, rejection_reason from orders where account_id = $1 order by symbol`, [accountId])).rows;
    expect(o.find((x) => x.symbol === SYMS.split)).toMatchObject({ status: "CANCELLED", rejection_reason: "corporate_action" });
    // The mid-sized fall is reported, and neither its holding nor its order is touched.
    expect(r.unrecognised).toEqual([{ symbol: SYMS.crash, exDate: DAY, prevClose: 300, close: 200 }]);
    expect(by[SYMS.crash]).toMatchObject({ qty: 4 });
    expect(o.find((x) => x.symbol === SYMS.crash)).toMatchObject({ status: "PENDING" });
  });

  it("is idempotent: a second run on the same day changes nothing", async () => {
    const r = await apply(DAY);
    expect(r.applied).toEqual([]);
    const [h] = (await q(`select qty from holdings where account_id = $1 and symbol = $2`, [accountId, SYMS.split])).rows;
    expect(h.qty).toBe(20);
    const ev = (await q(`select count(*)::int n from corporate_action_events where symbol = any($1)`, [Object.values(SYMS)])).rows[0];
    expect(ev.n).toBe(2);
  });
});
