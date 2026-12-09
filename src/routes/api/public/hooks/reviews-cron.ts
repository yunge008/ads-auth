// 「评论查看」每晚同步驱动（docs/LISTING_REVIEWS_PLAN.md）。
// pg_cron `reviews-nightly`（北京 00:35 / 01:35 / 02:35，避开 tts-daily-sync 的每小时第 17 分）带 x-cron-key 调本路由；
// 本路由循环调 Edge Function `reviews` action=step（每次 ≤ 约 100s），8 分钟内没跑完的由下一轮从游标续跑；
// 每晚快照完成后继续补出单历史（一次性，到截止日往前 180 天）；全部站点快照跑完后调 alert_scan：累计评价数达标且累计平均分新跌破门槛的 listing 合并发一条飞书（FEISHU_BOT_WEBHOOK）。
// 同步有报错也发飞书。
import { isCronCaller } from "@/lib/cron-caller.server";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

const HARD_BUDGET_MS = 8 * 60 * 1000;
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function postFeishu(title: string, lines: string[]) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  }).catch((e) => console.error("[reviews-cron] 飞书发送失败", (e as Error).message));
}

type StepRes = { finished?: boolean; pending?: string[]; backfill_pending?: string[]; results?: { shop: string; done: boolean; idx: number; total: number; calls: number; error?: string }[]; error?: string };
type AlertItem = { site: string; pid: string; sku: string | null; avg: number; n: number; n30: number; bad30: number; new: boolean };

export const Route = createFileRoute("/api/public/hooks/reviews-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const db = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
        const { data: cronKey, error } = await db.rpc("get_gmv_cron_secret");
        if (error || !cronKey) return jsonRes({ error: "missing vault secret gmv_max_cron_secret" }, 500);
        const call = async (body: Record<string, unknown>) => {
          const r = await fetch(`${supabaseUrl}/functions/v1/reviews`, {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: anonKey, Authorization: `Bearer ${anonKey}`, "x-cron-key": cronKey as string },
            body: JSON.stringify(body),
          });
          const text = await r.text();
          try { return JSON.parse(text); } catch { return { error: `HTTP ${r.status} ${text.slice(0, 300)}` }; }
        };

        const started = Date.now();
        const problems: string[] = [];
        let last: StepRes = {};
        let rounds = 0;
        while (Date.now() - started < HARD_BUDGET_MS) {
          rounds++;
          last = (await call({ action: "step" })) as StepRes;
          if (last.error) { problems.push(`同步：${last.error}`); break; }
          for (const x of last.results ?? []) if (x.error) problems.push(`${x.shop}：${x.error}`);
          if (last.finished && !(last.backfill_pending ?? []).length) break; // 快照和出单回补都完成
          if ((last.results ?? []).every((x) => x.error)) break; // 剩下的站点都报错，不空转
        }
        let alerts: AlertItem[] = [];
        if (last.finished) {
          const a = (await call({ action: "alert_scan" })) as { items?: AlertItem[]; threshold?: number; min_reviews?: number; error?: string };
          if (a.error) problems.push(`差评提示：${a.error}`);
          alerts = (a.items ?? []).filter((x) => x.new);
          if (alerts.length) {
            await postFeishu(`评分低于 ${Number(a.threshold).toFixed(1)} 的链接（累计 ≥ ${a.min_reviews} 条）`, alerts.map((x) =>
              `${x.site} · ${x.sku ?? "-"} · ${x.pid} · 当前 ${Number(x.avg).toFixed(2)} · 近30天评论 ${x.n30} · 差评 ${x.bad30}`));
          }
        }
        // 抓取 vs 接口 3 天前条数核对（负责人 2026-12-02：星级以抓取为主，接口只做核对；差异大的发飞书）
        if (last.finished) {
          const c = (await call({ action: "crawl_check" })) as { d?: string; items?: { site: string; crawl: number[]; api: number[]; diff_products: number; products: { pid: string; crawl: number; api: number }[] }[]; error?: string };
          if (c.error) problems.push(`抓取核对：${c.error}`);
          const items = c.items ?? [];
          if (items.length) {
            const sum = (v: number[]) => v.reduce((a, x) => a + x, 0);
            await postFeishu(`评论条数核对 ${c.d}：抓取 vs 接口差异大`, items.flatMap((x) => [
              `${x.site} · 接口 ${sum(x.api)} · 抓取 ${sum(x.crawl)} · 差 ${sum(x.crawl) - sum(x.api)} · 1–5★ 接口 ${x.api.join("/")} 抓取 ${x.crawl.join("/")} · ${x.diff_products} 个商品不一致`,
              ...x.products.map((p) => `　${p.pid}：接口 ${p.api} · 抓取 ${p.crawl}`),
            ]).slice(0, 60));
          }
        }
        if (problems.length) await postFeishu("评论查看：每晚同步需处理", problems.slice(0, 30));
        return jsonRes({ ok: problems.length === 0, elapsed_ms: Date.now() - started, rounds, finished: !!last.finished, pending: last.pending ?? [], backfill_pending: last.backfill_pending ?? [], alerts: alerts.length, problems });
      },
    },
  },
});
