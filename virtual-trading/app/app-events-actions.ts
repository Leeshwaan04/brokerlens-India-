"use server";

// Counts installs and opens of the installed app (components/AppInstall.tsx).
// Signed-in practice accounts only, so an anonymous caller cannot add rows,
// and at most one row per account, event, device type and day, however often
// it is called. The platform is one of three words, never the user agent.

import { getCurrentAccount } from "@/lib/auth";
import { trackOncePerDay } from "@/lib/events";

const PLATFORMS = new Set(["ios", "android", "desktop"]);

export async function trackAppEventAction(kind: unknown, platform: unknown): Promise<void> {
  if (kind !== "app_installed" && kind !== "app_opened") return;
  const current = await getCurrentAccount();
  if (!current?.account) return;
  const p = typeof platform === "string" && PLATFORMS.has(platform) ? platform : "other";
  await trackOncePerDay(kind, { platform: p }, current.account.id, "platform");
}
