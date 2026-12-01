// Builds the charting engine (engine.js, both sites) and the Plus indicators
// (plus.js, the paper app only) to static files, and copies the vendored
// renderer into the paper app's public folder. `--check` builds to memory and
// fails if an output is over budget or a checked-in copy is stale.
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const check = process.argv.includes("--check");
const BUDGET_GZ = 30 * 1024; // the engine itself; the renderer (62 KB gz) is separate

const bundle = async (entry, globalName) =>
  (
    await build({
      entryPoints: [resolve(here, entry)],
      bundle: true,
      minify: true,
      format: "iife",
      globalName,
      target: "es2020",
      legalComments: "none",
      write: false,
    })
  ).outputFiles[0].text;

const code = await bundle("src/index.ts", "BrokerLensCharting");
// The Plus indicators are a separate file that only the paper app loads, so
// brokerlens.in's stock pages carry none of that code.
const plusCode = await bundle("src/plus-entry.ts", "BrokerLensChartingPlus");
const PLUS_BUDGET_GZ = 20 * 1024;
let over = false;
for (const [name, text, budget] of [["engine.js", code, BUDGET_GZ], ["plus.js", plusCode, PLUS_BUDGET_GZ]]) {
  const gz = gzipSync(text).length;
  console.log(`${name} ${(text.length / 1024).toFixed(1)} KB raw, ${(gz / 1024).toFixed(1)} KB gzip (budget ${budget / 1024} KB)`);
  if (gz > budget) {
    console.error(`${name} is over its size budget`);
    over = true;
  }
}
if (over) process.exit(1);

const targets = [
  [resolve(repo, "virtual-trading/public/charting/engine.js"), code],
  [resolve(repo, "site/assets/js/charting/engine.js"), code],
  [resolve(repo, "virtual-trading/public/charting/plus.js"), plusCode],
];
if (check) {
  const stale = targets.filter(([t, text]) => !existsSync(t) || readFileSync(t, "utf8") !== text).map(([t]) => t);
  if (stale.length) {
    console.error("stale build output (run: npm run build in charting/):\n" + stale.join("\n"));
    process.exit(1);
  }
  console.log("build output is current");
} else {
  for (const [t, text] of targets) {
    mkdirSync(dirname(t), { recursive: true });
    writeFileSync(t, text);
  }
  const lwcSrc = resolve(repo, "site/assets/js/vendor/lightweight-charts.standalone.production.js");
  const lwcDst = resolve(repo, "virtual-trading/public/charting/lightweight-charts.js");
  copyFileSync(lwcSrc, lwcDst);
  console.log("wrote", targets.map(([t]) => t).join(", "), "and lightweight-charts.js");
}
