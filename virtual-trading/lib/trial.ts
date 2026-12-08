// The free 7-day Plus trial: one per email address, ever.
//
// When a users row is first written (lib/auth.ts ensureUserRow, or Clerk's
// user.created webhook, whichever comes first), the account claims the trial
// for its email address in trial_claims. A second account with the same
// address, including one made after deleting the first, finds the claim taken
// and starts without Plus. Only an HMAC of the normalised address is stored,
// keyed by the TRIAL_CLAIM_KEY secret; see the trialClaims table in schema.ts.
//
// The key must never change: one row in trial_claims (email_hash "check:...")
// records a fingerprint of the key in use, and with any other key no trial is
// given at all, loudly, rather than every address looking new again.
//
// Web Crypto only, so this runs on Node and on Workers.

import { eq, like } from "drizzle-orm";
import { trialPlusUntil } from "./billing";
import { getDb } from "./db";
import { trialClaims } from "./schema";

type Env = Record<string, string | undefined>;

// Characters that do not print: control characters, zero-width spaces and
// joiners, text-direction marks, the byte-order mark.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/**
 * One form per mailbox: lower case, no invisible characters, no "+tag", no
 * trailing dot on the domain, and for Gmail no dots and googlemail.com read
 * as gmail.com, since all of those reach the same inbox. Null when it is not
 * an email address.
 *
 * FROZEN: claims are stored under this form. A change makes some addresses
 * produce a different code, which reopens the trial for them, so any change
 * must also check the old form of the address.
 */
export function normaliseEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? "").replace(INVISIBLE, "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1 || /\s/.test(email)) return null;
  let local = email.slice(0, at).split("+")[0];
  let domain = email.slice(at + 1).replace(/\.+$/, "");
  if (!domain) return null;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return local ? `${local}@${domain}` : null;
}

/** The secret the address codes are made with, or null when it is not set. */
export function trialClaimKey(env: Env = process.env): string | null {
  const key = env.TRIAL_CLAIM_KEY?.trim();
  return key && key.length >= 32 ? key : null;
}

/** HMAC-SHA256 of the normalised address, as hex. */
export async function emailHash(normalised: string, key: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(normalised));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

const CHECK_PREFIX = "check:";
let keyCheckedFor: string | null = null;

/**
 * Whether `key` is the key the stored claims were made with. The first use
 * records its fingerprint; after that any other key fails, and nothing is
 * given or recorded with it. Cached per process once it passes.
 */
export async function trialKeyMatches(key: string): Promise<boolean> {
  if (keyCheckedFor === key) return true;
  const mine = `${CHECK_PREFIX}${await emailHash("__trial_key_check__", key)}`;
  const db = getDb();
  await db.insert(trialClaims).values({ emailHash: mine, userId: null }).onConflictDoNothing({ target: trialClaims.emailHash });
  const checks = await db.select({ h: trialClaims.emailHash }).from(trialClaims).where(like(trialClaims.emailHash, `${CHECK_PREFIX}%`));
  // Exactly ours: the key is unchanged. Two prints mean a different key was used
  // at some point; refuse until a person sorts it out (see LAUNCH.md).
  if (checks.length === 1 && checks[0].h === mine) {
    keyCheckedFor = key;
    return true;
  }
  console.error("TRIAL_CLAIM_KEY does not match the key the trial claims were made with: free-trial claims are off");
  return false;
}

/**
 * The claim code for an address under the configured, verified key, or null
 * (no usable address, no key, or a changed key).
 */
export async function trialClaimHash(email: string | null | undefined, env: Env = process.env): Promise<string | null> {
  const normalised = normaliseEmail(email);
  if (!normalised) return null;
  const key = trialClaimKey(env);
  if (!key) {
    console.error("TRIAL_CLAIM_KEY is not set: free-trial claims are off");
    return null;
  }
  if (!(await trialKeyMatches(key))) return null;
  return emailHash(normalised, key);
}

/**
 * Claims the trial for this account's email address and returns when it
 * ends, or null when the address has had a trial before (or there is no
 * usable address, or the key is missing or changed). Safe to call more than
 * once for the same account: the webhook and the first page load can both run
 * it, and both get the same end date.
 */
export async function claimTrial(userId: string, email: string | null | undefined, now: Date = new Date(), env: Env = process.env): Promise<Date | null> {
  if (!normaliseEmail(email)) {
    console.warn("an account without a usable email address started without the free trial");
    return null;
  }
  const hash = await trialClaimHash(email, env);
  if (!hash) return null;
  const db = getDb();
  await db.insert(trialClaims).values({ emailHash: hash, userId, claimedAt: now }).onConflictDoNothing({ target: trialClaims.emailHash });
  const [claim] = await db
    .select({ userId: trialClaims.userId, claimedAt: trialClaims.claimedAt })
    .from(trialClaims)
    .where(eq(trialClaims.emailHash, hash))
    .limit(1);
  if (!claim || claim.userId !== userId) return null;
  return trialPlusUntil(claim.claimedAt);
}

/** For /api/health: whether new accounts can get the trial right now. */
export async function trialsStatus(env: Env = process.env): Promise<"ok" | "off"> {
  const key = trialClaimKey(env);
  if (!key) return "off";
  try {
    return (await trialKeyMatches(key)) ? "ok" : "off";
  } catch {
    return "off";
  }
}

/** Test hook: forget the per-process key check. */
export function resetTrialKeyCheckForTests(): void {
  keyCheckedFor = null;
}
