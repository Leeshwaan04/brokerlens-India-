import { cache } from "react";
import { currentUser } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { users, virtualAccounts } from "./schema";
import { after } from "next/server";
import { devAuthUserId, getSessionUserId } from "./session";
import { touchLastActive } from "./events";
import { claimTrial } from "./trial";

export interface CurrentAccount {
  userId: string;
  account: typeof virtualAccounts.$inferSelect | null;
}

/**
 * The signed-in user id, and that user's virtual_accounts row if they have
 * completed broker onboarding. Call from a Server Component, Server Action or
 * Route Handler; redirect to /sign-in or /onboarding/broker as appropriate.
 */
export const getCurrentAccount = cache(async (): Promise<CurrentAccount | null> => {
  const userId = await getSessionUserId();
  if (!userId) return null;

  const db = getDb();
  const [account] = await db.select().from(virtualAccounts).where(eq(virtualAccounts.userId, userId)).limit(1);

  if (account) after(() => touchLastActive(account.id));
  return { userId, account: account ?? null };
});

/**
 * Makes sure this user has a users row before anything references it.
 * virtual_accounts.user_id is a foreign key to users.id, and that row was
 * only ever written by Clerk's user.created webhook, so a sign-up that
 * reached onboarding before the webhook arrived (or with no webhook
 * configured at all) failed with a foreign-key error instead of an account.
 */
export async function ensureUserRow(userId: string): Promise<void> {
  const db = getDb();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (existing) return;

  let email = "";
  let displayName: string | null = null;
  if (devAuthUserId()) {
    // One address per local test user, so each can have its own trial.
    email = `${userId}@localhost`;
    displayName = "Local developer";
  } else {
    const u = await currentUser();
    email = u?.primaryEmailAddress?.emailAddress ?? u?.emailAddresses?.[0]?.emailAddress ?? "";
    displayName = [u?.firstName, u?.lastName].filter(Boolean).join(" ") || null;
  }
  // The free Plus trial, unless this email address has had one before
  // (lib/trial.ts); an existing row (from the Clerk webhook) is left as it is.
  const plusUntil = await claimTrial(userId, email);
  await db.insert(users).values({ id: userId, email, displayName, plusUntil }).onConflictDoNothing({ target: users.id });
}
