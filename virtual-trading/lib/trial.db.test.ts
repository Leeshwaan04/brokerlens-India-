// One free trial per email address, against the LOCAL database. Skipped
// unless DATABASE_URL is a local database (loaded from .env.local).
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
const FIRST = "user_trial_unit_first";
const SECOND = "user_trial_unit_second";
const OTHER = "user_trial_unit_other";
const ADDRESS = "trial.unit+one@gmail.com";

describe.skipIf(!local || (process.env.TRIAL_CLAIM_KEY ?? "").length < 32)("free trial claims (local database)", () => {
  let client: pg.Client;
  let T: typeof import("./trial");
  let admin: typeof import("./account-admin");
  const hashOf = async (email: string) => T.emailHash(T.normaliseEmail(email)!, process.env.TRIAL_CLAIM_KEY!);
  const reset = async () => {
    for (const email of [ADDRESS, "other.unit@example.com", "pre.claims.unit@example.com"]) {
      await client.query(`delete from trial_claims where email_hash = $1`, [await hashOf(email)]);
    }
    await client.query(`delete from users where id = any($1)`, [[FIRST, SECOND, OTHER, "user_trial_unit_pre"]]);
  };

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    T = await import("./trial");
    admin = await import("./account-admin");
    await reset();
  });
  afterAll(async () => {
    await reset();
    await client.end();
  });

  it("gives the first account with an address seven days, and the same answer if asked again", async () => {
    const until = await T.claimTrial(FIRST, ADDRESS, new Date("2026-12-07T10:00:00Z"));
    expect(until?.toISOString()).toBe("2026-12-14T10:00:00.000Z");
    // The webhook and the first page load both ask; both get the same end.
    expect((await T.claimTrial(FIRST, ADDRESS, new Date("2026-12-07T10:05:00Z")))?.toISOString()).toBe("2026-12-14T10:00:00.000Z");
  });

  it("gives nothing to another account with the same mailbox, however it is written", async () => {
    for (const variant of [ADDRESS, "Trial.Unit@gmail.com", "trialunit+again@googlemail.com", " TRIALUNIT@GMAIL.COM "]) {
      expect(await T.claimTrial(SECOND, variant)).toBeNull();
    }
  });

  it("agrees when two requests for the same new account race", async () => {
    const [a, b] = await Promise.all([T.claimTrial(OTHER, "other.unit@example.com"), T.claimTrial(OTHER, "other.unit@example.com")]);
    expect(a).not.toBeNull();
    expect(a?.getTime()).toBe(b?.getTime());
  });

  it("keeps the claim, unlinked, when the account is deleted, so signing up again gives no trial", async () => {
    await client.query(`insert into users (id, email, plus_until) values ($1, $2, now() + interval '7 days')`, [FIRST, ADDRESS]);
    await admin.deleteUserData(FIRST);
    const { rows } = await client.query(`select user_id from trial_claims where email_hash = $1`, [await hashOf(ADDRESS)]);
    expect(rows).toEqual([{ user_id: null }]);
    // Once unlinked, only the month of the claim is kept.
    const { rows: when } = await client.query(`select claimed_at = date_trunc('month', claimed_at) as month_only from trial_claims where email_hash = $1`, [await hashOf(ADDRESS)]);
    expect(when[0].month_only).toBe(true);
    // Same id (as local sign-in reuses) or a new one: no second trial.
    expect(await T.claimTrial(FIRST, ADDRESS)).toBeNull();
    expect(await T.claimTrial("user_trial_unit_new", ADDRESS)).toBeNull();
  });

  it("gives no trial, and stores nothing, without the key", async () => {
    const { rows: before } = await client.query(`select count(*)::int n from trial_claims`);
    expect(await T.claimTrial("user_trial_unit_nokey", "nokey.unit@example.com", new Date(), {})).toBeNull();
    const { rows: after } = await client.query(`select count(*)::int n from trial_claims`);
    expect(after[0].n).toBe(before[0].n);
  });

  it("records a claim when an account from before claims existed is deleted, so it cannot come back for a trial", async () => {
    await client.query(`insert into users (id, email) values ('user_trial_unit_pre', 'Pre.Claims.Unit@example.com')`);
    expect((await client.query(`select 1 from trial_claims where email_hash = $1`, [await hashOf("pre.claims.unit@example.com")])).rows).toHaveLength(0);
    await admin.deleteUserData("user_trial_unit_pre");
    const { rows } = await client.query(`select user_id from trial_claims where email_hash = $1`, [await hashOf("pre.claims.unit@example.com")]);
    expect(rows).toEqual([{ user_id: null }]);
    expect(await T.claimTrial("user_trial_unit_pre_again", "pre.claims.unit+back@example.com")).toBeNull();
  });

  it("gives no trial at all, rather than treating every address as new, if the key ever changes", async () => {
    const otherKey = "0".repeat(64);
    const otherCheck = `check:${await T.emailHash("__trial_key_check__", otherKey)}`;
    try {
      expect(await T.claimTrial("user_trial_unit_newkey", "brand.new.unit@example.com", new Date(), { TRIAL_CLAIM_KEY: otherKey })).toBeNull();
      expect((await client.query(`select 1 from trial_claims where email_hash like 'check:%' and email_hash <> $1`, [otherCheck])).rows).toHaveLength(1);
    } finally {
      await client.query(`delete from trial_claims where email_hash = $1`, [otherCheck]);
      T.resetTrialKeyCheckForTests();
    }
    // The real key still works.
    expect(await T.trialsStatus()).toBe("ok");
  });

  it("gives no trial to an account without a usable address", async () => {
    expect(await T.claimTrial("user_trial_unit_noaddr", "")).toBeNull();
  });
});
