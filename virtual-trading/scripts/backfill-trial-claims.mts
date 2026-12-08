// One-off, after migration 0010: records a trial claim for the email address
// of every account that already exists, so an account made before
// trial_claims existed cannot be deleted and made again for another free
// trial. Prints counts only, never an address. Safe to re-run.
//
//   set -a; . ~/.config/brokerlens-paper/prod.env; set +a
//   DATABASE_URL="$SUPABASE_SESSION_URL" npx tsx scripts/backfill-trial-claims.mts
//
// TRIAL_CLAIM_KEY must be the same value as the worker's secret.

import { getDb } from "../lib/db";
import { trialClaims, users } from "../lib/schema";
import { emailHash, normaliseEmail, trialClaimKey, trialKeyMatches } from "../lib/trial";

const key = trialClaimKey();
if (!key) {
  console.error("Set TRIAL_CLAIM_KEY (the same value as the worker's secret).");
  process.exit(1);
}

// Refuse a key other than the one the claims were made with (it records the
// key's fingerprint on first use), so a stale or mistyped key writes nothing.
if (!(await trialKeyMatches(key))) {
  console.error("TRIAL_CLAIM_KEY does not match the key the claims were made with. Nothing was written.");
  process.exit(1);
}

const db = getDb();
const rows = await db.select({ id: users.id, email: users.email, createdAt: users.createdAt }).from(users);
let added = 0;
let noAddress = 0;
for (const row of rows) {
  const normalised = normaliseEmail(row.email);
  if (!normalised) {
    noAddress++;
    continue;
  }
  const inserted = await db
    .insert(trialClaims)
    .values({ emailHash: await emailHash(normalised, key), userId: row.id, claimedAt: row.createdAt })
    .onConflictDoNothing({ target: trialClaims.emailHash })
    .returning({ hash: trialClaims.emailHash });
  added += inserted.length;
}
console.log(JSON.stringify({ accounts: rows.length, claimsAdded: added, alreadyClaimed: rows.length - noAddress - added, noUsableAddress: noAddress }));
process.exit(0);
