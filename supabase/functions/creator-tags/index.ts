// 达人标签（接管 360，达人建联计划第 1 步，1214.616）
// 插件与网页共用；登录 = 本系统账号（x-admin-name + x-admin-passcode），需「outreach」页面权限。
// Body: { action, ... }
//   me                                   → { name, is_admin }（插件登录校验）
//   snapshot  { shop_id | site }         → 整站快照 { site, at, n, c: { 用户名: [当前归属, 360负责人, [标签...]] } }
//   tag_add   { shop_id | site, handle, tag }   BD 自定义群发标签（≤20 字）
//   tag_remove{ shop_id | site, handle, tag }   只删自己加的；管理员可删任何人的
//   import_360 { rows:[{handle, shop, owner, tag?, updated?}], replace_scope?:[{shop, owner}] }（第一批带：先删这些「站点 × 360负责人」的旧导入）  仅管理员；
//              店铺名 → 站点按 tts_shops（app_code 非 sea 用 app_code，否则 region）；每次最多 5,000 行，前端分批调。
// 数据库用量：插件只在登录 / 每天第一次打开时取一次快照并缓存在本机，不轮询（API_RATE_LIMITS §0 A5）。
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, verifyPasscode } from "../_shared/auth.ts";
import { normalizeHandle } from "../_shared/tts.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Shop = { shop_id: string; shop_name: string | null; region: string | null; app_code: string | null };
const siteOfShop = (s: Shop) => {
  const app = (s.app_code ?? "").trim();
  return app && app !== "sea" ? app.toUpperCase() : String(s.region ?? "").toUpperCase();
};
async function shops(): Promise<Shop[]> {
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_name,region,app_code");
  if (error) throw error;
  return (data ?? []) as Shop[];
}
async function resolveSite(b: { shop_id?: string; site?: string }): Promise<string> {
  if (b.site) return String(b.site).trim().toUpperCase();
  const id = String(b.shop_id ?? "").trim();
  if (!id) throw new Error("shop_id 或 site 必填");
  const s = (await shops()).find((x) => x.shop_id === id);
  if (!s) throw new Error(`tts_shops 里没有 shop_id=${id}`);
  return siteOfShop(s);
}
const cleanTag = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ").slice(0, 20);
const toDate = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  if (!s || s === "-") return null;
  const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};
const dash = (v: unknown) => { const s = String(v ?? "").trim(); return !s || s === "-" ? null : s; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const acc = await verifyPasscode(req, "outreach");
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");
    const db = admin();

    if (action === "me") return json({ name: acc.name, is_admin: acc.isAdmin });

    if (action === "snapshot") {
      const site = await resolveSite(b as { shop_id?: string; site?: string });
      const { data, error } = await db.rpc("creator_tag_snapshot", { p_site: site });
      if (error) throw error;
      return json(data);
    }

    if (action === "tag_add" || action === "tag_remove") {
      const site = await resolveSite(b as { shop_id?: string; site?: string });
      const handle = normalizeHandle(String(b.handle ?? ""));
      const tag = cleanTag(b.tag);
      if (!handle || !tag) throw new Error("handle、tag 必填");
      if (action === "tag_add") {
        const { error } = await db.from("creator_tags").upsert({ site, handle, tag, created_by: acc.name }, { onConflict: "site,handle,tag", ignoreDuplicates: true });
        if (error) throw error;
      } else {
        let q = db.from("creator_tags").delete().eq("site", site).eq("handle", handle).eq("tag", tag);
        if (!acc.isAdmin) q = q.eq("created_by", acc.name);
        const { error } = await q;
        if (error) throw error;
      }
      return json({ ok: true, site, handle, tag });
    }

    if (action === "import_360") {
      if (!acc.isAdmin) return json({ error: "仅管理员可导入 360 数据" }, 403);
      const rows = Array.isArray(b.rows) ? (b.rows as Record<string, unknown>[]) : [];
      if (!rows.length || rows.length > 5000) throw new Error("rows 每次 1–5,000 行");
      const byName = new Map((await shops()).map((s) => [String(s.shop_name ?? "").trim().toLowerCase(), siteOfShop(s)]));
      const scope = Array.isArray(b.replace_scope) ? (b.replace_scope as { shop?: string; owner?: string }[]) : [];
      for (const x of scope) {
        const site = byName.get(String(x.shop ?? "").trim().toLowerCase());
        const owner = dash(x.owner);
        if (!site) continue;
        let q = db.from("creator_360").delete().eq("site", site);
        q = owner ? q.eq("owner", owner) : q.is("owner", null);
        const { error } = await q;
        if (error) throw error;
      }
      const unknownShops = new Map<string, number>();
      const out = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const handle = normalizeHandle(String(r.handle ?? ""));
        const shop = String(r.shop ?? "").trim();
        const site = byName.get(shop.toLowerCase());
        if (!handle) continue;
        if (!site) { unknownShops.set(shop, (unknownShops.get(shop) ?? 0) + 1); continue; }
        out.set(`${site}|${handle}`, { site, handle, shop, owner: dash(r.owner), tag: dash(r.tag), updated_on: toDate(r.updated), imported_at: new Date().toISOString() });
      }
      const list = [...out.values()];
      for (let i = 0; i < list.length; i += 1000) {
        const { error } = await db.from("creator_360").upsert(list.slice(i, i + 1000), { onConflict: "site,handle" });
        if (error) throw error;
      }
      return json({ ok: true, received: rows.length, written: list.length, duplicate: rows.length - list.length - [...unknownShops.values()].reduce((a, n) => a + n, 0), unknown_shops: Object.fromEntries(unknownShops) });
    }

    throw new Error("action 只能是 me / snapshot / tag_add / tag_remove / import_360");
  } catch (error) {
    const status = (error as Error & { status?: number }).status ?? 400;
    return json({ error: (error as Error).message }, status);
  }
});
