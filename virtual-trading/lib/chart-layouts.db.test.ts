// Saved chart layouts against the LOCAL database. Skipped unless DATABASE_URL
// is a local database (loaded from .env.local).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";

try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  /* no .env.local: the suite skips */
}
const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const ME = "user_layouts_unit_me";
const OTHER = "user_layouts_unit_other";

describe.skipIf(!local)("chart layouts (local database)", () => {
  let client: pg.Client;
  let L: typeof import("./chart-layouts");
  let admin: typeof import("./account-admin");
  const reset = async () => {
    await client.query(`delete from chart_layouts where user_id = any($1)`, [[ME, OTHER]]);
    await client.query(`delete from users where id = any($1)`, [[ME, OTHER]]);
  };
  const prefs = (rsi: boolean) => L.cleanLayoutPrefs({ chartType: "line", indicators: { rsi } })!;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await reset();
    await client.query(`insert into users (id, email) values ($1, 'me@example.test'), ($2, 'other@example.test')`, [ME, OTHER]);
    L = await import("./chart-layouts");
    admin = await import("./account-admin");
  });
  afterAll(async () => {
    await reset();
    await client.end();
  });

  it("saves, and replaces a layout saved again under the same name in any case", async () => {
    const first = await L.saveChartLayout(ME, "Swing", prefs(false));
    expect(first).toMatchObject({ ok: true, replaced: false });
    const again = await L.saveChartLayout(ME, "SWING", prefs(true));
    expect(again).toMatchObject({ ok: true, replaced: true });
    expect(again.ok && first.ok && again.id === first.id).toBe(true);
    const list = await L.listChartLayouts(ME);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("SWING");
    expect((list[0].prefs.indicators as Record<string, boolean>).rsi).toBe(true);
  });

  it("keeps at most 10 per person, but replacing still works when full", async () => {
    for (let i = 2; i <= 10; i++) expect((await L.saveChartLayout(ME, `Layout ${i}`, prefs(false))).ok).toBe(true);
    expect(await L.saveChartLayout(ME, "Eleventh", prefs(false))).toEqual({ ok: false, reason: "full" });
    expect((await L.saveChartLayout(ME, "layout 5", prefs(true))).ok).toBe(true);
    expect(await L.listChartLayouts(ME)).toHaveLength(10);
    // Someone else's cap is their own.
    expect((await L.saveChartLayout(OTHER, "Swing", prefs(false))).ok).toBe(true);
  });

  it("lists only the person's own layouts, sorted by name, and deletes only their own", async () => {
    const mine = await L.listChartLayouts(ME);
    const keys = mine.map((l) => l.name.toLowerCase());
    expect(keys).toEqual([...keys].sort());
    const [theirs] = await L.listChartLayouts(OTHER);
    expect(await L.deleteChartLayout(ME, theirs.id)).toBe(false);
    expect(await L.listChartLayouts(OTHER)).toHaveLength(1);
    expect(await L.deleteChartLayout(ME, mine[0].id)).toBe(true);
    expect(await L.listChartLayouts(ME)).toHaveLength(9);
  });

  it("refuses a save for an account that does not exist", async () => {
    expect(await L.saveChartLayout("user_layouts_unit_missing", "Swing", prefs(false))).toEqual({ ok: false, reason: "no_user" });
  });

  it("goes with the account when the account is deleted", async () => {
    expect(await admin.deleteUserData(ME)).toBe(true);
    const { rows } = await client.query(`select count(*)::int n from chart_layouts where user_id = $1`, [ME]);
    expect(rows[0].n).toBe(0);
    expect(await L.listChartLayouts(OTHER)).toHaveLength(1);
  });
});
