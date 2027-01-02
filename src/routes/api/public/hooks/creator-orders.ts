// 达人出单日报 页面接口。鉴权：x-admin-passcode，需「达人出单」页面权限或管理员。
// POST body:
//   {action:"query", start, end, countries?}   区间数据（素材 × 商品 聚合 + 逐日）+ 设置 + 各广告户同步状态
//   {action:"refresh_step", cursor}             立即刷新今天和昨天，分步（≤20 秒/步），返回 next 续跑
//   {action:"names_step", cursor}               给新 VID 补达人名，分步
//   {action:"settings", t_vid, t_cr, own_kw}    保存爆单门槛 / 官号关键词
//   {action:"month", dim:"C|M|S", met:"o|g|c|r", from, to, sites?, q?, mix?, mixSite?, sku?, sort, dir, offset, limit}   月度视图（库内分页）
//   {action:"split", start, end}                联盟订单拆自然 / 广告；{action:"specs", site, sku, start, end}  货号下单规格
//   {action:"mix_list"} / {action:"mix_add", vid, site, account, out_vid?} / {action:"mix_del", id}   混剪登记（一般用户只能删自己的）
//   {action:"mat_import", cursor}               管理员：导入飞书历史 + 逐月汇总，分步
//   {action:"own_status"}                       自有账号表（飞书「发布账号表」）现有数量与最近同步时间
//   {action:"own_sync"}                         立即同步「发布账号表」（经 cron key 调 feishu-read-editors，免另配页面权限）
import { createFileRoute } from "@tanstack/react-router";
import {
  adminDb,
  checkCoPasscode,
  enrichNames,
  fetchMedia,
  packRows,
  queryRange,
  queryStale,
  queryTop,
  sgDate,
  syncAll,
} from "@/lib/creator-orders.server";
import { applySku, importStep, mixAdd, mixDelete, mixList, monthQuery, posted, specs, split, whoami } from "@/lib/mat.server";

/** 整页结果缓存（co_payload_cache，1 天内的都用）；表未建（migration 20261202100000 未执行）时返回 null */
async function readPayloadCache(db: ReturnType<typeof adminDb>, start: string, end: string, siteKey: string) {
  const { data, error } = await db
    .from("co_payload_cache")
    .select("built_at,payload")
    .eq("d_start", start)
    .eq("d_end", end)
    .eq("site_key", siteKey)
    .gt("built_at", new Date(Date.now() - 86400_000).toISOString())
    .maybeSingle();
  if (error || !data?.payload) return null;
  return data as { built_at: string; payload: string };
}
async function writePayloadCache(db: ReturnType<typeof adminDb>, start: string, end: string, siteKey: string, payload: string) {
  const { error } = await db
    .from("co_payload_cache")
    .upsert({ d_start: start, d_end: end, site_key: siteKey, built_at: new Date().toISOString(), payload }, { onConflict: "d_start,d_end,site_key" });
  if (error && !/does not exist|schema cache|PGRST205/i.test(error.message)) console.warn("[creator-orders] payload cache write", error.message);
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export const Route = createFileRoute("/api/public/hooks/creator-orders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const t0 = Date.now();
        const db = adminDb();
        const authErr = await checkCoPasscode(db, request);
        const tAuth = Date.now();
        if (authErr) return jsonRes({ error: authErr }, 401);
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        // 1221.713（负责人 12-21）：手动同步 / 补名 / 改门槛 / 同步发布账号表（写库、重运算）只给管理员
        if (["refresh_step", "names_step", "settings", "own_sync", "mat_import"].includes(String(body.action))) {
          const adminErr = await checkCoPasscode(db, request, "", "管理员");
          if (adminErr) return jsonRes({ error: adminErr }, 403);
        }
        try {
          switch (body.action) {
            case "query": {
              if (!isDate(body.start) || !isDate(body.end))
                return jsonRes({ error: "start / end 需为 YYYY-MM-DD" }, 400);
              const countries =
                Array.isArray(body.countries) && body.countries.length
                  ? (body.countries as unknown[]).map(String)
                  : null;
              // body.top = N：只要第一屏（合计 + 走势 + 订单前 N 个达人）；co_query_top 未建时回落全量
              const top = Number(body.top) > 0 ? Math.min(200, Math.round(Number(body.top))) : 0;
              const siteKey = countries ? [...countries].sort().join(",") : "";
              // 1202.454：首屏先读「整页结果缓存」（已含归属、已打包），原样返回，不再现算归属 / 打包
              if (top > 0) {
                const pc = await readPayloadCache(db, String(body.start), String(body.end), siteKey);
                if (pc) {
                  const timing = `stale;dur=0, auth;dur=${tAuth - t0}, db;dur=${Date.now() - tAuth}, owner;dur=0, pack;dur=0`;
                  return new Response(`{"partial":null,"stale":${JSON.stringify(pc.built_at)},` + pc.payload.slice(1), {
                    headers: { "Content-Type": "application/json", "Server-Timing": timing },
                  });
                }
              }
              // 首屏优先用最近一份缓存秒开（stale=true，页面随后取最新全量）；没有缓存才走 co_query_top
              const stale =
                top > 0
                  ? await queryStale(db, String(body.start), String(body.end), countries)
                  : null;
              const t =
                top > 0 && !stale
                  ? await queryTop(db, String(body.start), String(body.end), countries, top)
                  : null;
              const r =
                stale ??
                t ??
                (await queryRange(db, String(body.start), String(body.end), countries));
              await applySku(db, r.rows);
              const tDb = Date.now();
              const core = JSON.stringify({
                packed: packRows(r.rows, String(body.start), String(body.end)),
                settings: r.settings,
                states: r.states,
                roles: (r as { roles?: Record<string, string> }).roles ?? {},
                left: (r as { left?: Record<string, string | null> }).left ?? {},
              });
              const payload =
                `{"partial":${JSON.stringify(t?.partial ?? null)},"stale":${JSON.stringify(stale ? stale.builtAt : null)},` +
                core.slice(1);
              // 最新全量 → 存进整页结果缓存（表未建时忽略）
              if (!stale && !t) await writePayloadCache(db, String(body.start), String(body.end), siteKey, core);
              // 各段耗时（毫秒）：页面悬停「更新于」可见，便于定位慢在哪
              // db = 查数据（不含归属）；owner = 归属同事（缓存未命中时跑归因引擎）
              const ownerMs = (r as { ownerMs?: number }).ownerMs ?? 0;
              const timing = `${stale ? "stale" : top > 0 && t ? "first" : "full"};dur=0, auth;dur=${tAuth - t0}, db;dur=${tDb - tAuth - ownerMs}, owner;dur=${ownerMs}, pack;dur=${Date.now() - tDb}`;
              // 1201.419：撤回手动 gzip——经平台转发后浏览器解析失败、页面显示空（负责人 12-01 实测）；压缩交给平台
              return new Response(payload, {
                headers: { "Content-Type": "application/json", "Server-Timing": timing },
              });
            }
            case "refresh_step": {
              // 分步：每步 ≤20 秒，页面按 next 续跑（Lovable 服务端单次请求时长有限）
              const r = await syncAll(db, {
                days: [sgDate(-1), sgDate(0)],
                deadline: Date.now() + 20_000,
                start: Number(body.cursor) || 0,
              });
              // 手动刷新后整页缓存作废，免得 5 分钟内再打开还是旧数（1202.454）
              await db.from("co_payload_cache").delete().gte("built_at", "2000-01-01");
              return jsonRes(r);
            }
            case "media": {
              // 页面当前显示的封面 / 视频 / 头像（1209.595）+ SKU 表 PID 主图（1214.614）；每次最多 300 个 VID、100 个达人、60 个 PID
              const pairs = (x: unknown, n: number) =>
                (Array.isArray(x) ? x : [])
                  .filter((p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2)
                  .slice(0, n)
                  .map(([a, b]) => [String(a), String(b)] as [string, string]);
              return jsonRes(
                await fetchMedia(
                  db,
                  pairs(body.vids, 300),
                  pairs(body.creators, 100),
                  Date.now() + 15_000,
                  pairs(body.pids, 60),
                ),
              );
            }
            case "month":
              return jsonRes(await monthQuery(db, body));
            case "split":
              if (!isDate(body.start) || !isDate(body.end)) return jsonRes({ error: "start / end 需为 YYYY-MM-DD" }, 400);
              return jsonRes({ rows: await split(db, String(body.start), String(body.end)) });
            case "specs":
              if (!isDate(body.start) || !isDate(body.end)) return jsonRes({ error: "start / end 需为 YYYY-MM-DD" }, 400);
              return jsonRes({ rows: await specs(db, String(body.site), String(body.sku), String(body.start), String(body.end)) });
            case "posted": // 导出用：{vids} → {VID: 发布日期}
              return jsonRes(await posted(db, body.vids));
            case "mix_list":
              return jsonRes(await mixList(db, await whoami(db, request)));
            case "mix_add":
              return jsonRes(await mixAdd(db, await whoami(db, request), body));
            case "mix_del":
              return jsonRes(await mixDelete(db, await whoami(db, request), Number(body.id) || 0));
            case "mat_import":
              return jsonRes(await importStep(db, Math.max(0, Math.round(Number(body.cursor) || 0))));
            case "names_step": {
              const r = await enrichNames(db, Date.now() + 20_000, Number(body.cursor) || 0);
              return jsonRes(r);
            }
            case "settings": {
              const t_vid = Math.max(1, Math.round(Number(body.t_vid) || 10));
              const t_cr = Math.max(1, Math.round(Number(body.t_cr) || 20));
              const own_kw = String(body.own_kw ?? "artphro")
                .trim()
                .slice(0, 40);
              const { error } = await db
                .from("co_settings")
                .upsert({ id: 1, t_vid, t_cr, own_kw, updated_at: new Date().toISOString() });
              if (error) throw new Error(error.message);
              await db.from("co_payload_cache").delete().gte("built_at", "2000-01-01");
              return jsonRes({ ok: true, t_vid, t_cr, own_kw });
            }
            case "own_status": {
              const { data, error } = await db
                .from("co_own_accounts")
                .select("synced_at")
                .order("synced_at", { ascending: false });
              if (error) throw new Error(error.message);
              return jsonRes({ n: data?.length ?? 0, at: data?.[0]?.synced_at ?? null });
            }
            case "own_sync": {
              const { data: key, error: ke } = await db.rpc("get_gmv_cron_secret");
              if (ke || !key) throw new Error(`取定时密钥失败：${ke?.message ?? "空"}`);
              const anon =
                process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
              const r = await fetch(
                `${process.env.SUPABASE_URL}/functions/v1/feishu-read-editors`,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "x-cron-key": key as string,
                    apikey: anon,
                    Authorization: `Bearer ${anon}`,
                  },
                  body: JSON.stringify({ action: "own_accounts" }),
                  signal: AbortSignal.timeout(60_000),
                },
              );
              const j = (await r.json().catch(() => ({}))) as {
                own_accounts?: number;
                error?: string;
              };
              if (!r.ok || j.error) throw new Error(j.error ?? `HTTP ${r.status}`);
              return jsonRes({ n: j.own_accounts ?? 0 });
            }
            default:
              return jsonRes({ error: "未知 action" }, 400);
          }
        } catch (e) {
          return jsonRes({ error: (e as Error).message }, 500);
        }
      },
    },
  },
});
