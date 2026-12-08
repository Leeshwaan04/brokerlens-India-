// Starting over, and deleting everything a user has, in one transaction each.

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { trialClaimHash } from "./trial";
import {
  chartLayouts,
  ctaClicks,
  events,
  holdings,
  orders,
  payments,
  performanceSnapshots,
  realizedPnlEvents,
  trialClaims,
  users,
  virtualAccounts,
  watchlistItems,
} from "./schema";

/**
 * Clears an account's portfolio and trade history and restores its starting
 * cash, keeping the account, its practice broker and its watchlist. Rows are
 * deleted children first because the foreign keys do not cascade.
 */
export async function resetPortfolio(accountId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [account] = await tx.select().from(virtualAccounts).where(eq(virtualAccounts.id, accountId)).for("update");
    if (!account) return;
    await tx.delete(realizedPnlEvents).where(eq(realizedPnlEvents.accountId, accountId));
    await tx.delete(performanceSnapshots).where(eq(performanceSnapshots.accountId, accountId));
    await tx.delete(holdings).where(eq(holdings.accountId, accountId));
    await tx.delete(orders).where(eq(orders.accountId, accountId));
    await tx
      .update(virtualAccounts)
      .set({ cashBalance: account.startingBalance, createdAt: new Date() })
      .where(eq(virtualAccounts.id, accountId));
  });
}

/**
 * Deletes a user and every row tied to them, as the privacy notice promises.
 * Account-opening clicks and usage events are kept as anonymous counts: the
 * link to the account is removed, so nothing left identifies the person.
 */
export async function deleteUserData(userId: string): Promise<boolean> {
  // The address's trial claim, made before the transaction (it may record the
  // key check on first use). Null without a usable address or key.
  const [person] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  const claim = person ? await trialClaimHash(person.email).catch(() => null) : null;
  return getDb().transaction(async (tx) => {
    const accounts = await tx.select({ id: virtualAccounts.id }).from(virtualAccounts).where(eq(virtualAccounts.userId, userId));
    const ids = accounts.map((a) => a.id);
    if (ids.length) {
      await tx.update(ctaClicks).set({ accountId: null }).where(inArray(ctaClicks.accountId, ids));
      await tx.update(events).set({ accountId: null }).where(inArray(events.accountId, ids));
      await tx.delete(watchlistItems).where(inArray(watchlistItems.accountId, ids));
      await tx.delete(realizedPnlEvents).where(inArray(realizedPnlEvents.accountId, ids));
      await tx.delete(performanceSnapshots).where(inArray(performanceSnapshots.accountId, ids));
      await tx.delete(holdings).where(inArray(holdings.accountId, ids));
      await tx.delete(orders).where(inArray(orders.accountId, ids));
      await tx.delete(virtualAccounts).where(inArray(virtualAccounts.id, ids));
    }
    // Paid records are kept for tax, unlinked from the person; checkouts that
    // were never paid are not tax records and go.
    await tx.delete(payments).where(and(eq(payments.userId, userId), ne(payments.status, "paid")));
    await tx.update(payments).set({ userId: null }).where(eq(payments.userId, userId));
    await tx.delete(chartLayouts).where(eq(chartLayouts.userId, userId));
    // The trial claim stays, so the address cannot start a second free trial,
    // but nothing links it to this account any more, and only its month is
    // kept. An address with no claim yet (an account from before claims
    // existed) gets one now, so deleting can never reopen the trial.
    await tx
      .update(trialClaims)
      .set({ userId: null, claimedAt: sql`date_trunc('month', ${trialClaims.claimedAt})` })
      .where(eq(trialClaims.userId, userId));
    if (claim) {
      await tx
        .insert(trialClaims)
        .values({ emailHash: claim, userId: null, claimedAt: sql`date_trunc('month', now())` })
        .onConflictDoNothing({ target: trialClaims.emailHash });
    }
    const deleted = await tx.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
    return deleted.length > 0 || ids.length > 0;
  });
}
