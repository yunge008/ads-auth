// 达人出单日报 页面接口。鉴权：x-admin-passcode，需「达人出单」页面权限或管理员。
// POST body:
//   {action:"query", start, end, countries?}   区间数据（素材 × 商品 聚合 + 逐日）+ 设置 + 各广告户同步状态
//   {action:"refresh_step", cursor}             立即刷新今天和昨天，分步（≤20 秒/步），返回 next 续跑
//   {action:"names_step", cursor}               给新 VID 补达人名，分步
//   {action:"settings", t_vid, t_cr, own_kw}    保存爆单门槛 / 官号关键词
//   {action:"own_status"}                       自有账号表（飞书「发布账号表」）现有数量与最近同步时间
//   {action:"own_sync"}                         立即同步「发布账号表」（经 cron key 调 feishu-read-editors，免另配页面权限）
import { createFileRoute } from "@tanstack/react-router";
import {
  adminDb,
  checkCoPasscode,
  enrichNames,
  packRows,
  queryRange,
  sgDate,
  syncAll,
} from "@/lib/creator-orders.server";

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
        try {
          switch (body.action) {
            case "query": {
              if (!isDate(body.start) || !isDate(body.end))
                return jsonRes({ error: "start / end 需为 YYYY-MM-DD" }, 400);
              const countries =
                Array.isArray(body.countries) && body.countries.length
                  ? (body.countries as unknown[]).map(String)
                  : null;
              const r = await queryRange(db, String(body.start), String(body.end), countries);
              const tDb = Date.now();
              const payload = JSON.stringify({
                packed: packRows(r.rows, String(body.start), String(body.end)),
                settings: r.settings,
                states: r.states,
              });
              // 各段耗时（毫秒）：页面悬停「更新于」可见，便于定位慢在哪
              const timing = `auth;dur=${tAuth - t0}, db;dur=${tDb - tAuth}, pack;dur=${Date.now() - tDb}`;
              // gzip（1201.418）：浏览器自动解压；全站点 7 天实测 5.1MB → 0.5MB
              if (/\bgzip\b/.test(request.headers.get("accept-encoding") ?? ""))
                return new Response(
                  new Blob([payload]).stream().pipeThrough(new CompressionStream("gzip")),
                  {
                    headers: {
                      "Content-Type": "application/json",
                      "Content-Encoding": "gzip",
                      Vary: "Accept-Encoding",
                      "Server-Timing": timing,
                    },
                  },
                );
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
              return jsonRes(r);
            }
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
