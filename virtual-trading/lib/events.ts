// Server-side product analytics. See the events table in schema.ts for what
// may and may not be stored.

import { cookies } from "next/headers";
import { eq, and, gte, or, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "./db";
import { events, virtualAccounts, type EventName } from "./schema";
import { istDate } from "./market-calendar";
import { CAMPAIGN_COOKIE, CAMPAIGN_TAG } from "./campaign";

type Props = Record<string, string | number | boolean | null>;

/** Records one event. Never throws: analytics must not break a user action. */
export async function track(name: EventName, props: Props = {}, accountId: string | null = null): Promise<void> {
  try {
    await getDb().insert(events).values({ name, props, accountId });
  } catch (err) {
    console.error("event tracking failed", name, err);
  }
}

/** Midnight at the start of today in India, as an instant. */
export function istDayStart(now: Date = new Date()): Date {
  return new Date(`${istDate(now)}T00:00:00+05:30`);
}

/**
 * Records an event at most once per account per day (India time), and per
 * value of `sameProp` when given. For events a signed-in user can trigger by
 * repeating a call, so the counts stay meaningful and the table cannot be
 * flooded. A transaction lock on (event, account, value, day) makes calls at
 * the same instant wait their turn, so even a burst records one row.
 * Never throws.
 */
export async function trackOncePerDay(name: EventName, props: Props, accountId: string, sameProp?: string): Promise<void> {
  try {
    const value = sameProp ? String(props[sameProp] ?? "") : "";
    const now = new Date();
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${name}|${accountId}|${value}|${istDate(now)}`}, 0))`);
      const conditions = [eq(events.name, name), eq(events.accountId, accountId), gte(events.createdAt, istDayStart(now))];
      if (sameProp) conditions.push(sql`${events.props}->>${sameProp} = ${value}`);
      const [seen] = await tx.select({ id: events.id }).from(events).where(and(...conditions)).limit(1);
      if (!seen) await tx.insert(events).values({ name, props, accountId });
    });
  } catch (err) {
    console.error("event tracking failed", name, err);
  }
}

/** An order value as a coarse bucket, never the exact amount. */
export function valueBucket(rupees: number): string {
  if (rupees < 10_000) return "under_10k";
  if (rupees < 50_000) return "10k_50k";
  if (rupees < 1_00_000) return "50k_1l";
  if (rupees < 5_00_000) return "1l_5l";
  return "5l_plus";
}

// The cookie and tag rules live in campaign.ts, which proxy.ts imports.
export { CAMPAIGN_COOKIE, encodeCampaign } from "./campaign";
const TAG = CAMPAIGN_TAG;

export async function readCampaign(): Promise<Props> {
  try {
    const raw = (await cookies()).get(CAMPAIGN_COOKIE)?.value ?? "";
    const [source, medium, campaign] = raw.split("|");
    if (!source || !TAG.test(source)) return {};
    return {
      utm_source: source,
      utm_medium: medium && TAG.test(medium) ? medium : null,
      utm_campaign: campaign && TAG.test(campaign) ? campaign : null,
    };
  } catch {
    return {};
  }
}

/** Marks the account active today (India time), writing at most once per account per day. */
export async function touchLastActive(accountId: string): Promise<void> {
  const today = istDate();
  try {
    await getDb()
      .update(virtualAccounts)
      .set({ lastActiveOn: today })
      .where(and(eq(virtualAccounts.id, accountId), or(isNull(virtualAccounts.lastActiveOn), lt(virtualAccounts.lastActiveOn, today))));
  } catch (err) {
    console.error("last-active update failed", err);
  }
}
