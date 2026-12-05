import fs from "node:fs";
import { db, hooks, QUERIES } from "./shim.mts";
import { loadAttrContext } from "../../supabase/functions/_shared/attribution-report.ts";
import { attributeRows, normalizeCreativeType, pairResults } from "../../supabase/functions/_shared/attribution.ts";
const [scenario, outF] = process.argv.slice(2);
const only = (process.env.COUNTRIES ?? "").split(",").filter(Boolean);
if (scenario === "api") hooks.rewrite = (t, w) => t === "ad_uploads" && w.includes(`"source" = 'api'`) ? w.map((x) => x === `"status" = 'READY'` ? `"status" in ('READY','STANDBY')` : x) : w;
const BY = JSON.parse(fs.readFileSync("byup.json", "utf8"));
hooks.local = (t, w) => {
  if (t !== "ad_upload_agg_nz") return undefined;
  const m = w.map((x) => x.match(/^"upload_id" = '([0-9a-f-]+)'$/)).find(Boolean);
  if (!m || !BY[m[1]]) return undefined;
  let rows = [...BY[m[1]]].sort((a: any, b: any) => (a.id < b.id ? -1 : 1));
  if (w.includes(`"vid" <> ''`)) rows = rows.filter((r: any) => r.vid !== "" && r.vid != null);
  if (w.length > (w.includes(`"vid" <> ''`) ? 2 : 1)) throw new Error("unexpected filter " + w.join(" & "));
  return rows;
};
const K = JSON.parse(fs.readFileSync("keys.json", "utf8"));
const t0 = Date.now();
const ctx = await loadAttrContext(db, { month: process.env.MONTH ?? "2026-11" });
console.error("ctx loaded", (Date.now() - t0) / 1000, "s");
const keys = new Map<string, any>();
for (const c of Object.keys(K)) {
  if (only.length && !only.includes(c)) continue;
  for (const r of K[c][scenario === "api" ? "api" : "excel"] ?? []) {
    const id = [c, r.vid ?? "", r.account_name ?? "", r.creative_type ?? ""].join("\u0001");
    const p = r.posted_at ? r.posted_at.replace(" ", "T").replace(/\+00$/, "+00:00") : null;
    const k = keys.get(id) ?? { country: c, vid: r.vid ?? "", account: r.account_name ?? "", ct: r.creative_type ?? "", posted: p, gmv: 0, cost: 0, orders: 0 };
    if (p && (!k.posted || p < k.posted)) k.posted = p;
    k.gmv += +r.gmv || 0; k.cost += +r.cost || 0; k.orders += +r.orders || 0;
    keys.set(id, k);
  }
}
const ks = [...keys.values()];
const inputs = ks.map((k, i) => ({ key: `k:${i}`, creativeType: normalizeCreativeType(k.ct), vid: k.vid, accountName: k.account, country: k.country,
  postedAt: k.posted, postedAtSource: k.posted ? "sheet" : null, currency: "USD", cost: k.cost, grossRevenue: k.gmv, orders: k.orders }));
const run = attributeRows(inputs as any, ctx);
const out: any[] = [];
for (const { input, result } of pairResults(inputs as any, run.rows)) {
  const k = ks[Number(input.key.slice(2))];
  out.push([k.country, k.vid, k.account, k.ct, result.bucket, result.staff ?? null, result.source ?? null, result.matchType ?? null, input.grossRevenue, input.cost, input.orders]);
}
fs.writeFileSync(outF, JSON.stringify(out));
console.error("keys", ks.length, "rows", out.length, "queries", QUERIES, "reviews", run.reviews?.length);
