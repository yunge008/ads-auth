// Cron entrypoint：每晚刷新一次 GMV 归因结果快照（第二层存储）。
// 等价于在页面上对最近几个月各点一次「立即重算」：读第一层 ad_upload_agg + 当下的飞书登记数据，
// 跑一次全站点全人员归因，把结果写进 attribution_runs / attribution_run_rows，前台直接读最新快照。
//
// Auth: 需要 `apikey: <SUPABASE_PUBLISHABLE_KEY>` 头（pg_cron 传入）。
// 调下游 Edge Function 时带 `x-cron-key`（vault secret），由 verify_gmv_cron_key RPC 校验以跳过管理口令。
import { isCronCaller } from "@/lib/cron-caller.server";
import { changedSites, type Fetched } from "@/lib/refetch-diff";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

/** 默认刷新最近 3 个「有已完成上传批次」的月份。 */
const DEFAULT_LOOKBACK_MONTHS = 3;

type PlanEntry = {
  month: string;
  run_id?: string;
  remaining?: number;
  skipped?: boolean;
  reason?: string;
  error?: string;
};

type RefreshResult = {
  months?: string[];
  staged?: boolean;
  plans?: PlanEntry[];
  results?: Array<{ month: string; ok: boolean; error?: string }>;
  error?: string;
};

export const Route = createFileRoute("/api/public/hooks/attribution-cron")({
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

        let lookback = DEFAULT_LOOKBACK_MONTHS;
        let months: string[] | undefined;
        // 1206.580：每个定时任务只跑一个月（offset = 最近第几个月，0 起）。原来一次请求串行跑 3 个月，
        // 12-06 07:00 那轮 12 月 2 分钟 + 11 月 4.3 分钟后，pg_net 600 秒超时断开，10 月判到一半进程被回收 → 「后台重算进程已中断」。
        let offset: number | undefined;
        let count = 1;
        // 1206.588：按日历选月（新加坡时间当月往前数 N 个月），不依赖「最近有就绪上传的月份」。
        // attribution-snapshot-nightly-2 每月 2、5 号 08:20 用 {"calendar_offset":1} 重算上月，保证算的就是上月。
        let calendarOffset: number | undefined;
        // 1227.815：补跑（新加坡 07:50）。07:00 那次成功了就什么都不做；没成功（如 12-27 服务端 1102 中断）才重算。
        let onlyIfMissing = false;
        // 0103.907：上月重抓后，数据与上次快照所用的一致就不重算
        let onlyIfChanged = false;
        try {
          const body = (await request.json()) as { lookback_months?: number; months?: string[]; offset?: number; count?: number; calendar_offset?: number; only_if_missing?: boolean; only_if_changed?: boolean };
          onlyIfMissing = body?.only_if_missing === true;
          onlyIfChanged = body?.only_if_changed === true;
          if (Number.isFinite(body?.calendar_offset)) calendarOffset = Math.max(0, Math.min(24, Math.round(Number(body.calendar_offset))));
          if (Number.isFinite(body?.offset)) offset = Math.max(0, Math.round(Number(body.offset)));
          if (Number.isFinite(body?.count)) count = Math.max(1, Math.min(24, Math.round(Number(body.count))));
          if (body?.lookback_months && Number.isFinite(body.lookback_months)) {
            lookback = Math.max(1, Math.min(24, Math.round(body.lookback_months)));
          }
          if (Array.isArray(body?.months) && body.months.length) months = body.months;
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

        const startedAt = Date.now();

        // 重算由这里分步驱动：Edge Function 一次请求只做一件事（建分片 → 判一片 → 收尾），
        // 因为它有 CPU 配额，整月二十几万个判定键一口气判完必然被掐断。
        const call = async (body: Record<string, unknown>) => {
          const r = await fetch(`${supabaseUrl}/functions/v1/attribution-upload`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-cron-key": cronKey as string,
              apikey: anonKey,
              Authorization: `Bearer ${anonKey}`,
            },
            body: JSON.stringify(body),
          });
          const text = await r.text();
          if (!r.ok) throw new Error(`attribution-upload ${r.status}: ${text.slice(0, 400)}`);
          return JSON.parse(text) as Record<string, unknown>;
        };

        // 2026-11-26：改为逐月「建分片 → 判 → 收尾」。原来第一步一次请求同时给近 3 个月建分片，
        // 11-25 晚 08/09/10 三个月数据量变大后这一步超过 Edge Function 单次请求时限，响应没回来，
        // 三条快照停在 RUNNING、判定与收尾都没被调用（11-24 的 06/07/08 恰好没超）。
        if (!months?.length && calendarOffset !== undefined) {
          const sg = new Date(Date.now() + 8 * 3600 * 1000); // 新加坡 UTC+8
          const d = new Date(Date.UTC(sg.getUTCFullYear(), sg.getUTCMonth() - calendarOffset, 1));
          months = [`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`];
        }
        let monthList: string[] = months ?? [];
        if (!monthList.length) {
          const { data: ups, error: upErr } = await admin
            .from("ad_uploads")
            .select("month")
            .eq("status", "READY")
            .order("month", { ascending: false })
            .limit(2000);
          if (upErr) {
            return new Response(JSON.stringify({ error: upErr.message }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            });
          }
          for (const r of (ups ?? []) as { month: string }[]) {
            if (r.month && !monthList.includes(r.month)) monthList.push(r.month);
          }
          monthList = monthList.slice(0, lookback);
          if (offset !== undefined) monthList = monthList.slice(offset, offset + count);
        }

        if (onlyIfMissing) {
          const month = monthList[0];
          // 今天 07:00（新加坡）= 前一天 23:00 UTC；早于它的快照不含当天 03:15 抓的数据，不算成功
          const since = new Date(Math.floor((startedAt + 3600_000) / 86400_000) * 86400_000 - 3600_000).toISOString();
          const { data: runs, error: runErr } = await admin
            .from("attribution_runs")
            .select("status, started_at, heartbeat_at")
            .eq("month", month ?? "")
            .gte("started_at", since)
            .in("status", ["READY", "RUNNING"]);
          if (runErr) {
            return new Response(JSON.stringify({ ok: false, error: runErr.message }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            });
          }
          const rows = (runs ?? []) as { status: string; started_at: string; heartbeat_at: string | null }[];
          const skipped = !month
            ? "没有就绪月份"
            : rows.some((x) => x.status === "READY")
              ? "今天已成功"
              : rows.some((x) => startedAt - Date.parse(x.heartbeat_at ?? x.started_at) < 600_000)
                ? "正在重算"
                : null;
          if (skipped) {
            return new Response(
              JSON.stringify({ ok: true, elapsed_ms: Date.now() - startedAt, skipped, months: monthList }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          monthList = [month!];
        }

        if (onlyIfChanged && monthList[0]) {
          const month = monthList[0];
          const [last, got] = await Promise.all([
            admin.from("attribution_runs").select("started_at").eq("month", month).eq("status", "READY").order("started_at", { ascending: false }).limit(1),
            admin.from("gmv_api_daily").select("country, updated_at, detail").eq("month", month).eq("phase", "done").order("updated_at", { ascending: false }).limit(200),
          ]);
          const since = (last.data?.[0] as { started_at: string } | undefined)?.started_at;
          // 读不到比对依据就照常重算
          if (!last.error && !got.error && since && got.data?.length && !changedSites(got.data as Fetched[], since).length) {
            return new Response(
              JSON.stringify({ ok: true, elapsed_ms: Date.now() - startedAt, skipped: "重抓数据与上次快照一致", months: monthList }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
        }

        const payload: RefreshResult = { months: monthList, plans: [] };
        const results: Array<{ month: string; ok: boolean; error?: string }> = [];
        for (const month of monthList) {
          try {
            const started = (await call({ action: "refresh", source: "CRON", months: [month] })) as RefreshResult;
            const plan = (started.plans ?? [])[0];
            if (!plan) {
              results.push({ month, ok: false, error: "refresh 未返回计划" });
              continue;
            }
            payload.plans?.push(plan);
            if (plan.error) {
              results.push({ month, ok: false, error: plan.error });
              continue;
            }
            if (plan.skipped || !plan.run_id) {
              results.push({ month, ok: true });
              continue;
            }
            for (let i = 0; i < 500; i++) {
              // 1206.585：单片失败等几秒重试（服务端已改成重复提交安全），连续 3 次失败才放弃该月
              let r: { done?: boolean; remaining?: number } = {};
              for (let attempt = 1; ; attempt++) {
                try {
                  r = (await call({
                    action: "refresh",
                    source: "CRON",
                    stage: "judge",
                    run_id: plan.run_id,
                    months: [month],
                  })) as { done?: boolean; remaining?: number };
                  break;
                } catch (e) {
                  if (attempt >= 3) throw e;
                  await new Promise((res) => setTimeout(res, 10000 * attempt));
                }
              }
              if (r.done || Number(r.remaining ?? 0) === 0) break;
            }
            await call({
              action: "refresh",
              source: "CRON",
              stage: "finish",
              run_id: plan.run_id,
              months: [month],
            });
            results.push({ month, ok: true });
          } catch (e) {
            results.push({ month, ok: false, error: (e as Error).message });
          }
        }
        payload.results = results;

        // 预算归因结果页右侧「未归因达人 / 无素材达人」（1222.725）：新快照让缓存失效，原来由当天第一个打开页面的人现算，
        // 常超过前端 120 秒上限。这里在快照同一窗口内算好；失败不影响快照结果，页面仍可现算。
        const warm: Array<{ month: string; ms: number; error?: string }> = [];
        for (const month of results.filter((x) => x.ok).map((x) => x.month)) {
          const t0 = Date.now();
          try {
            for (let i = 0; i < 14; i++) {
              const r = (await call({ action: "unmatched_trend", month })) as { pending?: string[] };
              if (!r.pending?.length) break;
            }
            await call({ action: "novid_creators", months: [month] });
            warm.push({ month, ms: Date.now() - t0 });
          } catch (e) {
            warm.push({ month, ms: Date.now() - t0, error: (e as Error).message });
          }
        }

        const failed = results.filter((x) => !x.ok);
        console.log(
          `[attribution-cron] refreshed ${(payload.results ?? []).length} month(s) in ${Date.now() - startedAt}ms` +
            (failed.length ? `, ${failed.length} failed` : ""),
        );
        return new Response(
          JSON.stringify({
            ok: failed.length === 0,
            elapsed_ms: Date.now() - startedAt,
            months: payload.months ?? [],
            results: payload.results ?? [],
            warm,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    },
  },
});
