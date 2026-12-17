// Cron entrypoint：飞书「达人建联登记表」脚本回写（Edge Function `xinpin-tuiguang-calc` mode=write）。
//
// body.tables 决定写哪部分（pg_cron 传入）：
//   ["u"]                  建联表「其他同事已建联」列，新加坡 08:00–21:00 每小时（沿用 job 名 xinpin-u-10min）
//   ["xinpin","chanpin"]   新品推广 / 产品推广计划 统计（负责人已改回公式，job `xinpin-calc-hourly` 不再使用）
// 目标表 / 数据表只从 Edge Function 环境变量取（XINPIN_DATA_SPREADSHEET / XINPIN_TARGET_SPREADSHEET），
// cron 身份不接受请求体里的表链接，避免被改成写源表。
// 失败发飞书机器人（FEISHU_BOT_WEBHOOK）：连续失败满 6 轮（≈半天）才发，之后每再满 6 轮发一次；单次偶发失败只记 gmv_max_sync_state（负责人 12-17）。
import { isCronCaller } from "@/lib/cron-caller.server";
import { XINPIN_U_ALERT_EVERY, failStreak, shouldAlert, streakNote } from "@/lib/fail-streak";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

const TIMEOUT_MS = 140 * 1000;

async function postFeishuBot(title: string, lines: string[]): Promise<void> {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) {
    console.warn("[xinpin-calc-cron] FEISHU_BOT_WEBHOOK not set, skip notification");
    return;
  }
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        msg_type: "post",
        content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } },
      }),
    });
  } catch (e) {
    console.warn(`[xinpin-calc-cron] feishu bot failed: ${(e as Error).message}`);
  }
}

export const Route = createFileRoute("/api/public/hooks/xinpin-calc-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const admin = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: cronKey, error: secretErr } = await admin.rpc("get_gmv_cron_secret");
        if (secretErr || !cronKey) {
          return new Response(JSON.stringify({ error: "missing vault secret gmv_max_cron_secret" }), { status: 500 });
        }

        let tables: string[] = ["u"];
        try {
          const b = (await request.json()) as { tables?: unknown };
          if (Array.isArray(b?.tables) && b.tables.every((x) => ["u", "xinpin", "chanpin"].includes(String(x)))) {
            tables = b.tables.map(String);
          }
        } catch {
          /* 空 body → 默认只刷 U 列 */
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        let ok = false;
        let summary = "";
        try {
          const r = await fetch(`${supabaseUrl}/functions/v1/xinpin-tuiguang-calc`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-cron-key": cronKey as string,
              apikey: anonKey,
              Authorization: `Bearer ${anonKey}`,
            },
            body: JSON.stringify({ mode: "write", tables }),
            signal: ctrl.signal,
          });
          const text = await r.text();
          const j = JSON.parse(text) as { ok?: boolean; error?: string; elapsed_ms?: number; feishu_api_calls?: number };
          ok = r.ok && j.ok === true;
          summary = ok
            ? `耗时 ${Math.round((j.elapsed_ms ?? 0) / 1000)}s · 飞书 API ${j.feishu_api_calls ?? "?"} 次`
            : `HTTP ${r.status}：${j.error ?? text.slice(0, 300)}`;
        } catch (e) {
          summary = (e as Error).name === "AbortError" ? `超时（>${TIMEOUT_MS / 1000}s）` : (e as Error).message;
        } finally {
          clearTimeout(timer);
        }

        const stateId = `xinpin_calc_${tables.join("_")}`;
        const { data: prev } = await admin.from("gmv_max_sync_state").select("note").eq("id", stateId).maybeSingle();
        const streak = failStreak(prev?.note, ok);
        await admin.from("gmv_max_sync_state").upsert({
          id: stateId,
          last_synced_at: new Date().toISOString(),
          note: streakNote(streak, summary),
        });
        if (shouldAlert(streak)) {
          await postFeishuBot("建联表「其他同事已建联」刷新连续失败", [
            `已连续失败 ${streak} 轮（每小时一轮），最近一次：${summary}`,
            `下一轮继续自动重试；再连续失败 ${XINPIN_U_ALERT_EVERY} 轮才会再提醒`,
          ]);
        }
        return new Response(JSON.stringify({ ok, summary }), {
          status: ok ? 200 : 500,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  },
});
