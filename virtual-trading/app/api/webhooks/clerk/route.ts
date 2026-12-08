import type { NextRequest } from "next/server";
import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { getDb } from "@/lib/db";
import { users } from "@/lib/schema";
import { deleteUserData } from "@/lib/account-admin";
import { claimTrial } from "@/lib/trial";

export async function POST(request: NextRequest) {
  let event;
  try {
    // verifyWebhook checks the Svix signature headers against
    // CLERK_WEBHOOK_SIGNING_SECRET; it throws on a bad or missing signature.
    event = await verifyWebhook(request);
  } catch (err) {
    console.error("Clerk webhook signature verification failed", err);
    return new Response("Invalid signature", { status: 400 });
  }

  if (event.type === "user.created") {
    const { id, email_addresses, primary_email_address_id, first_name, last_name } = event.data;
    const primaryEmail =
      email_addresses?.find((e) => e.id === primary_email_address_id)?.email_address ?? email_addresses?.[0]?.email_address ?? "";
    const displayName = [first_name, last_name].filter(Boolean).join(" ") || null;

    // The free trial, unless this email address has had one before (lib/trial.ts).
    const plusUntil = await claimTrial(id, primaryEmail);
    const db = getDb();
    await db.insert(users).values({ id, email: primaryEmail, displayName, plusUntil }).onConflictDoNothing({ target: users.id });
  }

  if (event.type === "user.deleted" && event.data.id) {
    // The privacy notice promises deletion of the account and its practice data.
    await deleteUserData(event.data.id);
  }

  return new Response("OK", { status: 200 });
}
