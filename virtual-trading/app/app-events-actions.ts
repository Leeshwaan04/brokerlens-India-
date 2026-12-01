"use server";

// Counts installs and opens of the installed app (components/AppInstall.tsx).
// Signed-in practice accounts only, so an anonymous caller cannot add rows;
// the platform is one of three words, never the user agent.

import { getCurrentAccount } from "@/lib/auth";
import { track } from "@/lib/events";

const PLATFORMS = new Set(["ios", "android", "desktop"]);

export async function trackAppEventAction(kind: unknown, platform: unknown): Promise<void> {
  if (kind !== "app_installed" && kind !== "app_opened") return;
  const current = await getCurrentAccount();
  if (!current?.account) return;
  await track(kind, { platform: typeof platform === "string" && PLATFORMS.has(platform) ? platform : "other" }, current.account.id);
}
