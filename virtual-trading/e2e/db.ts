import { createHmac } from "node:crypto";
import pg from "pg";
import { loadLocalEnv } from "./env";

loadLocalEnv();
export const E2E_USER = "user_e2e";
/** The address local sign-in gives the e2e user (lib/auth.ts ensureUserRow). */
export const E2E_EMAIL = `${E2E_USER}@localhost`;

/** The trial-claim code for the e2e user's address, made as lib/trial.ts makes it. */
export function e2eTrialHash(): string {
  const key = (process.env.TRIAL_CLAIM_KEY ?? "").trim();
  if (key.length < 32) throw new Error("Set TRIAL_CLAIM_KEY in .env.local (openssl rand -hex 32) for the e2e run.");
  return createHmac("sha256", key).update(E2E_EMAIL).digest("hex");
}

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** Removes every row the e2e user owns, children first (as deleteUserData does). */
export async function purgeE2eUser() {
  const steps = [
    `update events set account_id = null where account_id in (select id from virtual_accounts where user_id = $1)`,
    `update cta_clicks set account_id = null where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from watchlist_items where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from realized_pnl_events where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from performance_snapshots where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from holdings where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from orders where account_id in (select id from virtual_accounts where user_id = $1)`,
    `delete from virtual_accounts where user_id = $1`,
    `delete from payments where user_id = $1`,
    `delete from chart_layouts where user_id = $1`,
    `delete from trial_claims where user_id = $1`,
    `delete from users where id = $1`,
  ];
  for (const s of steps) await sql(s, [E2E_USER]);
  // A claim left by a deleted run has no user id; match it by its code.
  await sql(`delete from trial_claims where email_hash = $1`, [e2eTrialHash()]);
}
