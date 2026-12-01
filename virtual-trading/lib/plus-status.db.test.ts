// The sign-up trial and how Plus status reads it, against the LOCAL database.
// Skipped unless DATABASE_URL is a local database (loaded from .env.local).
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
const USER = "user_plus_status_unit";

describe.skipIf(!local)("getPlusStatus (local database)", () => {
  let client: pg.Client;
  let billing: typeof import("./billing");
  const reset = async () => {
    await client.query(`delete from payments where user_id = $1`, [USER]);
    await client.query(`delete from users where id = $1`, [USER]);
  };

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await reset();
    billing = await import("./billing");
  });
  afterAll(async () => {
    await reset();
    await client.end();
  });

  it("reads a new account's trial as an active trial", async () => {
    const until = billing.trialPlusUntil();
    await client.query(`insert into users (id, email, plus_until) values ($1, 'plus-status@example.test', $2)`, [USER, until]);
    const s = await billing.getPlusStatus(USER);
    expect(s).toEqual({ active: true, until, trial: true });
  });

  it("is no longer a trial once a pass has been paid for, even with the same end date", async () => {
    await client.query(
      `insert into payments (user_id, plan, amount_paise, currency, mode, razorpay_order_id, razorpay_payment_id, status, paid_at)
       values ($1, 'plus_month', 9900, 'INR', 'test', $2, $3, 'paid', now())`,
      [USER, `unit:${crypto.randomUUID()}`, `pay_${crypto.randomUUID().slice(0, 12)}`],
    );
    expect((await billing.getPlusStatus(USER)).trial).toBe(false);
  });

  it("an unpaid checkout does not end the trial", async () => {
    await reset();
    await client.query(`insert into users (id, email, plus_until) values ($1, 'plus-status@example.test', $2)`, [USER, billing.trialPlusUntil()]);
    await client.query(
      `insert into payments (user_id, plan, amount_paise, currency, mode, razorpay_order_id) values ($1, 'plus_month', 9900, 'INR', 'test', $2)`,
      [USER, `unit:${crypto.randomUUID()}`],
    );
    expect((await billing.getPlusStatus(USER)).trial).toBe(true);
  });

  it("an expired trial is simply not active", async () => {
    await client.query(`update users set plus_until = now() - interval '1 minute' where id = $1`, [USER]);
    expect(await billing.getPlusStatus(USER)).toMatchObject({ active: false, trial: false });
  });
});
