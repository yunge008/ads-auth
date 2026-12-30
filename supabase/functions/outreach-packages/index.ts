// 达人筛选与任务包（1230.854，负责人 2026-12-30）。口径见 docs/OUTREACH_PACKAGES.md。不调 TikTok，不代发消息。
//
// Body: { action, ... }，页面权限 outreach
//   meta                                   → 可用站点、可指派的 BD、各地区达人库的列、站点冷却天数
//   import { region, file, cols, rows, first, last }   仅管理员；每次 ≤2,000 行
//              cols = [{name, type:"n"|"t"}]，rows = [[用户名, 昵称, {列序号: 值}]]；同地区同名列复用列号，同一达人覆盖更新
//   pick { site, bd, q, conds, sort, asc, only, offset, limit }   筛选一页 + 各类剔除人数（导出也用它，limit ≤5,000）
//   pkg_create { ...同上条件, n, skip, name, message }   生成任务包并推给中转 kol-relay
//   pkg_list                               任务包 + 进度（先向中转取最新状态）
//   pkg_items { id } / pkg_cancel { id }
// 站点权限：一般用户只能做自己当前负责的站点（staff_site_permissions）、只能建给自己；站长 / 管理员任意站点、任意 BD。
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, sameName, seesAll, verifyPasscode, type AppAccount } from "../_shared/auth.ts";
import { normalizeHandle } from "../_shared/tts.ts";
import { dutyStaff, type SitePermission } from "../_shared/siteDuty.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const err = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const RELAY = Deno.env.get("KOL_RELAY_URL") ?? "https://kol-relay.finance-order.workers.dev";
const sgToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

type Col = { k: string; name: string; type: "n" | "t" };
type Shop = { shop_id: string; region: string; site: string };
type Pkg = { id: string; site: string; shop_id: string; bd: string; name: string; message: string; total: number; state: string; created_by: string; created_at: string; expires_at: string; claimed_at: string | null; last_at: string | null };
type Item = { package_id: string; result: string | null };

const db = () => admin();
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(/schema cache|does not exist/.test(r.error.message) ? "SQL 20261230110000 未执行" : r.error.message);
  return r.data;
};

/** 中转的短时签名调用 */
async function relay<T>(body: Record<string, unknown>): Promise<T> {
  const key = Deno.env.get("KOL_RELAY_SIGN_KEY");
  if (!key) throw new Error("未配置 KOL_RELAY_SIGN_KEY");
  const ts = Date.now(), enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`#svc|${ts}`)))).map((x) => x.toString(16).padStart(2, "0")).join("");
  const res = await fetch(`${RELAY}/svc`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-kol-token": `#svc|${ts}|${sig}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`任务包中转：${j.error ?? `HTTP ${res.status}`}`);
  return j as T;
}

async function shops(): Promise<Shop[]> {
  const rows = must(await db().from("tts_shops").select("shop_id,region,app_code")) as { shop_id: string; region: string | null; app_code: string | null }[];
  return rows.map((s) => {
    const app = (s.app_code ?? "").trim(), region = String(s.region ?? "").toUpperCase();
    return { shop_id: s.shop_id, region, site: app && app !== "sea" ? app.toUpperCase() : region };
  }).sort((a, b) => a.site.localeCompare(b.site));
}

async function allowed(acc: AppAccount, all: Shop[]): Promise<Shop[]> {
  if (seesAll(acc)) return all;
  const perms = must(await db().from("staff_site_permissions").select("staff_name,country,start_date,end_date")) as SitePermission[];
  return all.filter((s) => dutyStaff(perms, s.site, sgToday()).some((n) => sameName(n, acc.name)));
}

const cooldowns = async () => ((must(await db().from("outreach_settings").select("value").eq("key", "cooldown_sites").maybeSingle()) as { value?: Record<string, number> } | null)?.value ?? {});

async function bdNames(): Promise<string[]> {
  const rows = must(await db().from("app_accounts").select("name,is_admin,tab_permissions,active").eq("active", true)) as { name: string; is_admin: boolean; tab_permissions: string[] | null }[];
  return rows.filter((r) => r.is_admin || (r.tab_permissions ?? []).includes("outreach")).map((r) => r.name).sort((a, b) => a.localeCompare(b, "zh"));
}

/** 筛选参数校验 → RPC 参数 */
async function args(acc: AppAccount, b: Record<string, unknown>) {
  const site = String(b.site ?? "").toUpperCase();
  const shop = (await allowed(acc, await shops())).find((s) => s.site === site);
  if (!shop) throw err(`${site || "该站点"} 不在你负责的站点里`, 403);
  const bd = seesAll(acc) && b.bd ? String(b.bd) : acc.name;
  if (bd !== acc.name && !(await bdNames()).includes(bd)) throw err(`没有可用账号「${bd}」`);
  const cols = ((must(await db().from("fm_regions").select("cols").eq("region", shop.region).maybeSingle()) as { cols: Col[] } | null)?.cols) ?? [];
  const conds = (Array.isArray(b.conds) ? b.conds : []).slice(0, 10).map((c: Record<string, unknown>) => {
    const col = cols.find((x) => x.k === c.k), v = String(c.v ?? "").trim(), op = String(c.op);
    if (!col) throw err("筛选列已不存在，刷新页面");
    if (col.type === "n" ? !["ge", "le"].includes(op) : op !== "has") throw err(`「${col.name}」的条件无效`);
    if (!v || (col.type === "n" && !/^-?\d+(\.\d+)?$/.test(v))) throw err(`「${col.name}」要填${col.type === "n" ? "数字" : "内容"}`);
    return { k: col.k, op, v };
  });
  const sort = cols.find((c) => c.k === b.sort && c.type === "n")?.k ?? "";
  return { shop, p: { p_region: shop.region, p_site: shop.site, p_shop: shop.shop_id, p_bd: bd, p_days: (await cooldowns())[shop.site] ?? 14, p_q: String(b.q ?? "").trim(), p_conds: conds, p_sort: sort, p_asc: !!b.asc } };
}

/** 进行中的任务包向中转取最新状态并落库（过期的在这里放开名单） */
async function refresh(): Promise<string | null> {
  const live = must(await db().from("outreach_packages").select("id").in("state", ["open", "claimed"])) as { id: string }[];
  if (!live.length) return null;
  try {
    for (let i = 0; i < live.length; i += 40) {
      const { pkgs } = await relay<{ pkgs: { id: string; missing?: boolean; state: string; claimed_at: number | null; last_at: number | null; items: unknown[] }[] }>({ op: "state", ids: live.slice(i, i + 40).map((x) => x.id) });
      const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
      for (const p of pkgs) {
        must(await db().rpc("pkg_apply", { p_id: p.id, p_state: p.missing ? "expired" : p.state, p_claimed: iso(p.claimed_at), p_last: iso(p.last_at), p_items: p.items ?? [] }));
      }
    }
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

async function ownPkg(acc: AppAccount, id: unknown): Promise<Pkg> {
  const p = must(await db().from("outreach_packages").select("*").eq("id", String(id ?? "")).maybeSingle()) as Pkg | null;
  if (!p || (!seesAll(acc) && !sameName(p.bd, acc.name))) throw err("没有这个任务包", 404);
  return p;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const acc = await verifyPasscode(req, "outreach");
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");

    if (action === "meta") {
      const all = await shops();
      const [mine, regions, cd, bds] = await Promise.all([
        allowed(acc, all), db().from("fm_regions").select("*").then(must), cooldowns(), seesAll(acc) ? bdNames() : [acc.name],
      ]);
      return json({
        me: acc.name, can_assign: seesAll(acc), can_import: acc.isAdmin, bds,
        sites: mine.map((s) => ({ site: s.site, region: s.region, days: cd[s.site] ?? 14 })),
        all_regions: [...new Set(all.map((s) => s.region))].sort(), regions,
      });
    }

    if (action === "import") {
      if (!acc.isAdmin) return json({ error: "仅管理员可导入" }, 403);
      const region = String(b.region ?? "").toUpperCase();
      if (!(await shops()).some((s) => s.region === region)) throw err(`没有地区 ${region}`);
      const inCols = (b.cols ?? []) as { name: string; type: "n" | "t" }[], rows = (b.rows ?? []) as [string, string, Record<string, unknown>][];
      if (!rows.length || rows.length > 2000 || inCols.length > 80) throw err("每次 1–2,000 行、最多 80 列");
      const old = must(await db().from("fm_regions").select("*").eq("region", region).maybeSingle()) as { cols: Col[]; rows: number } | null;
      const cols = [...(old?.cols ?? [])];
      let next = Math.max(0, ...cols.map((c) => Number(c.k.slice(1)))) + 1;
      const keyOf = inCols.map((c) => {
        const hit = cols.find((x) => x.name === c.name && x.type === c.type);
        if (hit) return hit.k;
        const k = `c${next++}`;
        // 同名但类型变了：旧列停用，用新列
        const i = cols.findIndex((x) => x.name === c.name);
        if (i >= 0) cols.splice(i, 1);
        cols.push({ k, name: String(c.name).slice(0, 60), type: c.type === "n" ? "n" : "t" });
        return k;
      });
      const at = new Date().toISOString(), out = new Map<string, Record<string, unknown>>();
      for (const [h, nick, vals] of rows) {
        const handle = normalizeHandle(h);
        if (!/^[a-z0-9_.]+$/.test(handle)) continue;
        const d: Record<string, unknown> = {};
        for (const [i, v] of Object.entries(vals ?? {})) {
          const c = inCols[Number(i)];
          if (!c || v === null || v === "") continue;
          d[keyOf[Number(i)]] = c.type === "n" ? Number(v) : String(v).slice(0, 200);
        }
        out.set(handle, { region, handle, nickname: String(nick ?? "").trim().slice(0, 100), d, imported_at: at });
      }
      // 先登记列号再写数据：中途失败时，已写的行不会指向没登记的列
      must(await db().from("fm_regions").upsert({ region, cols }, { onConflict: "region" }));
      const list = [...out.values()];
      for (let i = 0; i < list.length; i += 500) must(await db().from("fm_creators").upsert(list.slice(i, i + 500), { onConflict: "region,handle" }));
      if (b.last) {
        const { count, error } = await db().from("fm_creators").select("handle", { count: "exact", head: true }).eq("region", region);
        if (error) throw new Error(error.message);
        must(await db().from("fm_regions").update({ file_name: String(b.file ?? "").slice(0, 200), rows: count ?? 0, imported_at: at, imported_by: acc.name }).eq("region", region));
      }
      return json({ written: list.length, bad: rows.length - list.length });
    }

    if (action === "pick") {
      const { p } = await args(acc, b);
      const warn = b.offset ? null : await refresh(); // 翻页不重复查中转
      const page = must(await db().rpc("fm_page", { ...p, p_only: !!b.only, p_offset: Math.max(0, Number(b.offset) || 0), p_limit: Math.min(5000, Math.max(1, Number(b.limit) || 50)) }));
      return json({ ...(page as Record<string, unknown>), warn });
    }

    if (action === "pkg_create") {
      const { p } = await args(acc, b);
      const name = String(b.name ?? "").trim().slice(0, 60), message = String(b.message ?? "").replace(/\r\n/g, "\n");
      if (!name) throw err("任务名必填");
      if (!message.trim()) throw err("话术必填");
      if (message.length > 2000) throw err("话术最多 2,000 字");
      const warn = await refresh(); // 先把过期的包放开，再算可发
      if (warn) throw err(`${warn}，暂时不能生成任务包`);
      const { p_bd, ...rest } = p;
      const r = must(await db().rpc("pkg_create", { ...rest, p_bd, p_n: Number(b.n) || 0, p_skip: Array.isArray(b.skip) ? b.skip.map(String) : [], p_name: name, p_message: message, p_by: acc.name })) as { pkg: Pkg; items: [string, string][] };
      try {
        await relay({ op: "put", pkg: { id: r.pkg.id, site: r.pkg.site, bd: r.pkg.bd, name, message, items: r.items, created_at: Date.parse(r.pkg.created_at), expires_at: Date.parse(r.pkg.expires_at) } });
      } catch (e) {
        // 推不到中转 = 插件看不到：整包撤回，不占名单
        await relay({ op: "cancel", id: r.pkg.id }).catch(() => {});
        await db().from("outreach_packages").delete().eq("id", r.pkg.id);
        throw e;
      }
      return json({ id: r.pkg.id, total: r.pkg.total });
    }

    if (action === "pkg_list") {
      const warn = await refresh();
      let q = db().from("outreach_packages").select("id,site,bd,name,message,total,state,created_by,created_at,expires_at,claimed_at,last_at").order("created_at", { ascending: false }).limit(300);
      if (!seesAll(acc)) q = q.eq("bd", acc.name);
      const pkgs = must(await q) as Pkg[];
      const n: Record<string, Record<string, number>> = {};
      const ids = pkgs.map((x) => x.id);
      for (let i = 0; i < ids.length; i += 50) {
        for (let from = 0; ; from += 1000) {
          const part = must(await db().from("outreach_package_items").select("package_id,result").in("package_id", ids.slice(i, i + 50)).not("result", "is", null).order("package_id").order("handle").range(from, from + 999)) as Item[];
          for (const x of part) { const c = (n[x.package_id] ??= {}); c[x.result!] = (c[x.result!] ?? 0) + 1; }
          if (part.length < 1000) break;
        }
      }
      return json({ rows: pkgs.map((x) => ({ ...x, sent: n[x.id]?.sent ?? 0, blocked: n[x.id]?.blocked ?? 0, failed: n[x.id]?.failed ?? 0 })), warn });
    }

    if (action === "pkg_items") {
      const p = await ownPkg(acc, b.id);
      const rows = must(await db().from("outreach_package_items").select("handle,nickname,result,reason,at").eq("package_id", p.id).order("seq").limit(500));
      return json({ rows });
    }

    if (action === "pkg_cancel") {
      const p = await ownPkg(acc, b.id);
      if (!["open", "claimed"].includes(p.state)) throw err("任务包已结束");
      await relay({ op: "cancel", id: p.id });
      const warn = await refresh();
      if (warn) throw err(warn);
      return json({ ok: true });
    }

    throw err("action 无效");
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    return json({ error: (e as Error).message }, status);
  }
});
