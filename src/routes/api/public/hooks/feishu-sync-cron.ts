// Cron entrypoint：每晚把「读飞书 → 写自己库」的五个基础同步各跑一次（2026-11-17 加 ⑤ SKU 匹配表）。
// 等价于人工在页面上依次点：
//   ① 发样及素材统计 →「同步飞书数据」     （feishu-read-connection-stats）
//   ② GMV 归因·管理 →「同步达人登记」      （attribution-sync-creators）
//   ③ GMV 归因·管理 →「同步 GMV 目标」     （attribution-feishu / sync-targets）
//   ④ GMV 归因·管理 →「同步站点交接」      （attribution-feishu / sync-handovers）
//   ⑤ 人工归因白名单（attribution-feishu / sync-whitelist，2026-12-01，只读飞书）
//
// 排在北京 23:00，比归因快照（attribution-cron，北京 23:30）早半小时：
// 快照是拿「当下的登记数据」现算的，所以必须先把登记/目标/交接同步完，快照才用得上当天的新数据。
//
// 四步互相独立、按顺序串行执行：其中一步失败不影响后面几步，最后一起汇总；
// 有失败时发一条飞书机器人通知（FEISHU_BOT_WEBHOOK 未配置则只打日志）。
//
// Auth: 需要 `apikey: <SUPABASE_PUBLISHABLE_KEY>` 头（pg_cron 传入）。
// 调下游 Edge Function 时带 `x-cron-key`（vault secret），由 verify_gmv_cron_key RPC 校验以跳过管理口令。
import { isCronCaller } from "@/lib/cron-caller.server";
import { newProductsCard, newProductsText, newProductsTitle } from "@/lib/sku-new-card";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

/** 单步硬超时：正常几十秒，卡住就放弃这一步继续下一步，别把整晚的任务拖死。 */
const STEP_TIMEOUT_MS = 4 * 60 * 1000;

type StepResult = {
  step: string;
  ok: boolean;
  summary?: string;
  error?: string;
  elapsed_ms: number;
};

/** 发飞书卡片；被拒（非 2xx 或 code≠0）时退回富文本。 */
async function postFeishuCard(card: Record<string, unknown>, title: string, fallback: string[]): Promise<void> {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) return postFeishuBot(title, fallback);
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ msg_type: "interactive", card }) });
    const j = (await r.json().catch(() => ({}))) as { code?: number; StatusCode?: number };
    if (r.ok && !(j.code ?? j.StatusCode)) return;
    console.warn(`[feishu-sync-cron] card rejected HTTP ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  } catch (e) {
    console.warn(`[feishu-sync-cron] card fetch failed: ${(e as Error).message}`);
  }
  await postFeishuBot(title, fallback);
}

async function postFeishuBot(title: string, lines: string[]): Promise<void> {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) {
    console.warn("[feishu-sync-cron] FEISHU_BOT_WEBHOOK not set, skip notification");
    return;
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        msg_type: "post",
        content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } },
      }),
    });
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      console.warn(`[feishu-sync-cron] feishu bot HTTP ${r.status}: ${text.slice(0, 200)}`);
    }
  } catch (e) {
    console.warn(`[feishu-sync-cron] feishu bot fetch failed: ${(e as Error).message}`);
  }
}

export const Route = createFileRoute("/api/public/hooks/feishu-sync-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

        const callerKey =
          request.headers.get("apikey") ??
          request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
          "";
        if (!(await isCronCaller(request))) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        // 允许手动只跑其中几步（排查时用），默认四步全跑。
        let only: string[] | undefined;
        try {
          const body = (await request.json()) as { only?: string[] };
          if (Array.isArray(body?.only) && body.only.length) only = body.only;
        } catch {
          /* 空 body 正常 */
        }

        const admin = createClient(supabaseUrl, serviceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: cronKey, error: secretErr } = await admin.rpc("get_gmv_cron_secret");
        if (secretErr || !cronKey) {
          return new Response(
            JSON.stringify({ error: "missing vault secret gmv_max_cron_secret", detail: secretErr?.message }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }

        const callFn = async (fn: string, payload: Record<string, unknown>) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), STEP_TIMEOUT_MS);
          try {
            const r = await fetch(`${supabaseUrl}/functions/v1/${fn}`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-cron-key": cronKey as string,
                apikey: anonKey,
                Authorization: `Bearer ${anonKey}`,
              },
              body: JSON.stringify(payload),
              signal: ctrl.signal,
            });
            const text = await r.text();
            if (!r.ok) throw new Error(`${fn} ${r.status}: ${text.slice(0, 400)}`);
            return JSON.parse(text) as Record<string, unknown>;
          } finally {
            clearTimeout(timer);
          }
        };

        const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
        const steps: Array<{
          key: string;
          label: string;
          run: () => Promise<string>;
        }> = [
          {
            key: "connection-stats",
            label: "发样及素材统计",
            run: async () => {
              const r = await callFn("feishu-read-connection-stats", {});
              const missing = Array.isArray(r.missing_sheets) ? (r.missing_sheets as string[]) : [];
              return `写入 ${num(r.inserted)} 行 / ${num(r.sheets_synced)} 张表` +
                (missing.length ? `（缺失 sheet：${missing.join("、")}）` : "");
            },
          },
          {
            key: "creators",
            label: "同步达人登记",
            run: async () => {
              // 分片跑：Edge Function 有 150 秒墙钟上限，登记数据涨到六万行后一次做不完，
              // 函数会返回 done:false + next，这里带着 next 继续调直到 done。
              let r = await callFn("attribution-sync-creators", {});
              let rounds = 1;
              // 含 VID 行数要逐批累加：最后一批是 resolve_only（只解析归属、不写登记行），它返回的 registry_vid_rows 恒为 0；
              // 之前只取最后一批，备注里永远是「含 VID 0 行 ⚠ VID 强匹配会完全失效」的误报（1201.433 修）
              let vidRows = num(r.registry_vid_rows);
              const unfinished = (x: Record<string, unknown>) => x.done === false;
              while (unfinished(r) && rounds < 40) {
                const next = (r.next as Record<string, unknown> | undefined) ?? { resolve_only: true };
                try {
                  r = await callFn("attribution-sync-creators", next);
                } catch (e) {
                  // 归属解析（resolve_only）只读库 + 原子替换，重跑无副作用；网关超时/资源超限重试一次（1202.451）
                  const msg = (e as Error).message;
                  if (!next.resolve_only || !/IDLE_TIMEOUT|WORKER_RESOURCE_LIMIT| 50[234]:| 546:/.test(msg)) throw e;
                  console.warn(`[feishu-sync-cron] resolve_only 失败重试一次：${msg.slice(0, 200)}`);
                  r = await callFn("attribution-sync-creators", next);
                }
                vidRows += num(r.registry_vid_rows);
                rounds++;
              }
              if (unfinished(r)) throw new Error(`分片轮数超过上限（${rounds} 轮）仍未完成`);
              const missing = Array.isArray(r.missing_sheets) ? (r.missing_sheets as string[]) : [];
              let s = `登记 ${num(r.registry_rows)} 行（含 VID ${vidRows} 行）· 归属 ${num(r.ownership_keys)} 键 · 待审查 ${num(r.reviews_open)} · 分 ${rounds} 批`;
              if (missing.length) s += `（缺失 sheet：${missing.join("、")}）`;
              // 这两项会让归因静默失准，必须冒到通知里，不能只留在返回体里没人看。
              if (num(r.vid_precision_lost)) {
                s += `⚠ ${num(r.vid_precision_lost)} 个 VID 被飞书当数字返回、精度丢失已丢弃，请把对应列改成「文本」格式`;
              }
              if (!vidRows) s += "⚠ 本次没读到任何有效 VID，VID 强匹配会完全失效";
              return s;
            },
          },
          {
            key: "targets",
            label: "同步 GMV 目标",
            run: async () => {
              const r = await callFn("attribution-feishu", { action: "sync-targets" });
              const skipped = Array.isArray(r.skipped) ? (r.skipped as string[]) : [];
              return `${num(r.upserted)} 条` + (skipped.length ? `（跳过 ${skipped.length} 条）` : "");
            },
          },
          {
            key: "handovers",
            label: "同步站点交接",
            run: async () => {
              const r = await callFn("attribution-feishu", { action: "sync-handovers" });
              const skipped = Array.isArray(r.skipped) ? (r.skipped as string[]) : [];
              return (
                `交接 ${num(r.synced)} 条` +
                (r.permissions != null ? ` · 站点负责 ${num(r.permissions)} 条` : "") +
                (skipped.length ? `（跳过 ${skipped.length} 条）` : "")
              );
            },
          },
          {
            // 2026-12-01 新增：人工归因白名单（飞书「人工归因意见」→ attribution_whitelist，只读飞书，不写回）
            key: "whitelist",
            label: "同步人工归因白名单",
            run: async () => {
              const r = await callFn("attribution-feishu", { action: "sync-whitelist" });
              const errs = Array.isArray(r.errors) ? r.errors.length : 0;
              return `${num(r.valid)} 条` + (errs ? `（有误 ${errs} 行，见归因管理 → 人工白名单）` : "");
            },
          },
          {
            // 1215.621 新增（负责人 2026-12-14 批准，平行跑一个月）：TikTok Shop 接口 → sku_catalog，
            // 与飞书「SKU匹配表-TK」逐行比对后整张重写「SKU匹配表-TK-比对」；有新 PID 发飞书群提醒补成本。
            // 平行期不写源表、不改 sku_product_map（下一步「同步 SKU 匹配表」照旧读飞书）。
            key: "sku-catalog",
            label: "SKU 主表比对（平行期）",
            run: async () => {
              const a = await callFn("sku-catalog-sync", { action: "api" });
              const c = await callFn("sku-catalog-sync", { action: "compare" });
              const counts = (c.counts ?? {}) as Record<string, number>;
              const news = (Array.isArray(c.new_products) ? c.new_products : []) as Array<{
                country: string; product_id: string; title: string; skus: string[]; no_cost: string[];
              }>;
              if (news.length) {
                // 1222.718（负责人 12-22）：卡片表格，一行一个 PID，缺成本橙色
                const sheetUrl = String(c.sheet_url ?? "");
                const info = { appended: num(c.info_appended), url: c.info_url ? String(c.info_url) : undefined, error: c.info_append_error ? String(c.info_append_error) : undefined };
                await postFeishuCard(newProductsCard(news, sheetUrl, info), newProductsTitle(news), newProductsText(news, sheetUrl, info));
              }
              const apiErrs = Array.isArray(a.errors) ? (a.errors as string[]) : [];
              const show = ["一致", "新增", "商家SKU不同", "商品ID不同", "名称不同", "变体不同", "接口无", "已删除", "国家不同", "重复", "无授权店"]
                .filter((k) => counts[k]).map((k) => `${k} ${counts[k]}`).join(" · ");
              let s = `接口 ${num(a.skus)} 个 SKU · 比对 ${num(c.compare_rows)} 行：${show}`;
              if (num(c.detail_pending)) s += ` · 待补变体 ${num(c.detail_pending)} 个商品`;
              if (news.length) s += ` · 新 PID ${news.length} 个已发群`;
              if (num(c.info_appended)) s += ` · 商品信息表追加 ${num(c.info_appended)} 个待补成本 SKU`;
              if (c.info_append_error) s += ` · 写商品信息表失败：${String(c.info_append_error)}`;
              if (apiErrs.length) throw new Error(`${s}；接口列表失败：${apiErrs.join("；")}`);
              return s;
            },
          },
          {
            // 2026-11-17 新增：商品 SKU 映射（飞书「SKU匹配表-TK」→ sku_product_map），供申样审核显示商家 SKU
            key: "sku",
            label: "同步 SKU 匹配表",
            run: async () => {
              const r = await callFn("feishu-read-sku", {});
              return `${num(r.upserted ?? r.inserted ?? r.count ?? r.rows)} 行`;
            },
          },
          {
            // 2026-11-30 新增：剪辑表「发布账号表」→ co_own_accounts，供达人出单判定自有账号（官号 / 自有渠道号）
            key: "own-accounts",
            label: "同步自有账号",
            run: async () => {
              const r = await callFn("feishu-read-editors", { action: "own_accounts" });
              return `${num(r.own_accounts)} 个账号`;
            },
          },
        ];

        const startedAt = Date.now();
        const results: StepResult[] = [];
        for (const step of steps) {
          if (only && !only.includes(step.key)) continue;
          const t0 = Date.now();
          try {
            const summary = await step.run();
            results.push({ step: step.key, ok: true, summary, elapsed_ms: Date.now() - t0 });
            console.log(`[feishu-sync-cron] ${step.key} ok: ${summary}`);
          } catch (e) {
            const msg = (e as Error).name === "AbortError"
              ? `超时（>${Math.round(STEP_TIMEOUT_MS / 1000)}s）`
              : (e as Error).message;
            results.push({ step: step.key, ok: false, error: msg, elapsed_ms: Date.now() - t0 });
            console.error(`[feishu-sync-cron] ${step.key} failed: ${msg}`);
          }
        }

        const failed = results.filter((r) => !r.ok);
        const labelOf = (key: string) => steps.find((s) => s.key === key)?.label ?? key;

        // 记一行运行状态，方便事后查「昨晚到底同步没同步」。
        await admin.from("gmv_max_sync_state").upsert({
          id: "feishu_nightly_sync",
          last_synced_at: new Date().toISOString(),
          note: results
            .map((r) => `${labelOf(r.step)}：${r.ok ? r.summary : `失败 ${r.error}`}`)
            .join(" | ")
            .slice(0, 2000),
        });

        if (failed.length) {
          await postFeishuBot(
            "飞书基础数据自动同步异常",
            results.map((r) => `${r.ok ? "✅" : "❌"} ${labelOf(r.step)}：${r.ok ? r.summary : r.error}`),
          );
        }

        console.log(
          `[feishu-sync-cron] ${results.length} step(s) in ${Date.now() - startedAt}ms` +
            (failed.length ? `, ${failed.length} failed` : ""),
        );
        return new Response(
          JSON.stringify({ ok: failed.length === 0, elapsed_ms: Date.now() - startedAt, results }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    },
  },
});
