"use server";

// Saving and deleting Plus chart layouts, called from the chart on the Trade
// page. Server actions carry Next's own same-origin check. Saving needs Plus;
// deleting does not, so people can always remove what they stored.

import { after } from "next/server";
import { getCurrentAccount } from "@/lib/auth";
import { getPlusStatus } from "@/lib/billing";
import { isBusyError } from "@/lib/busy";
import {
  cleanLayoutName,
  cleanLayoutPrefs,
  deleteChartLayout,
  listChartLayouts,
  MAX_LAYOUTS,
  NAME_MAX,
  saveChartLayout,
  type ChartLayout,
} from "@/lib/chart-layouts";
import { trackOncePerDay } from "@/lib/events";

export type LayoutActionResult =
  | { ok: true; layouts: ChartLayout[]; id?: string; message: string }
  | { ok: false; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUSY = "The practice market is busy. Try again in a moment.";

export async function saveChartLayoutAction(rawName: unknown, rawPrefs: unknown): Promise<LayoutActionResult> {
  const current = await getCurrentAccount();
  if (!current) return { ok: false, message: "Sign in again to save layouts." };
  const name = cleanLayoutName(rawName);
  if (!name) return { ok: false, message: `Give the layout a name of 1 to ${NAME_MAX} characters.` };
  const prefs = cleanLayoutPrefs(rawPrefs);
  if (!prefs) return { ok: false, message: "This chart set-up could not be saved." };
  try {
    if (!(await getPlusStatus(current.userId)).active) {
      return { ok: false, message: "Saving layouts is part of Plus." };
    }
    const saved = await saveChartLayout(current.userId, name, prefs);
    if (!saved.ok) {
      return {
        ok: false,
        message:
          saved.reason === "full"
            ? `You have ${MAX_LAYOUTS} layouts, the most Plus keeps. Delete one, or save under an existing name to replace it.`
            : "Sign in again to save layouts.",
      };
    }
    const layouts = await listChartLayouts(current.userId);
    const accountId = current.account?.id ?? null;
    // Once a day per account: saving again and again must not flood the events table.
    if (accountId) after(() => trackOncePerDay("chart_layout_saved", { replaced: saved.replaced, count: layouts.length }, accountId));
    return { ok: true, layouts, id: saved.id, message: saved.replaced ? `Updated "${name}".` : `Saved "${name}".` };
  } catch (err) {
    if (isBusyError(err)) return { ok: false, message: BUSY };
    console.error("saveChartLayout failed", err);
    return { ok: false, message: "Could not save the layout. Try again." };
  }
}

export async function deleteChartLayoutAction(rawId: unknown): Promise<LayoutActionResult> {
  const current = await getCurrentAccount();
  if (!current) return { ok: false, message: "Sign in again to manage layouts." };
  if (typeof rawId !== "string" || !UUID.test(rawId)) return { ok: false, message: "That layout was not found." };
  try {
    const gone = await deleteChartLayout(current.userId, rawId);
    const layouts = await listChartLayouts(current.userId);
    return gone ? { ok: true, layouts, message: "Layout deleted." } : { ok: false, message: "That layout was not found." };
  } catch (err) {
    if (isBusyError(err)) return { ok: false, message: BUSY };
    console.error("deleteChartLayout failed", err);
    return { ok: false, message: "Could not delete the layout. Try again." };
  }
}
