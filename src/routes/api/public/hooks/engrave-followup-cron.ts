// 刻字订单客服跟进（负责人 2026-12-05，逻辑见 src/lib/engrave-followup.server.ts）。
//
// 调用方：
//   ① pg_cron `engrave-followup`（北京 07:50 / 12:50 / 16:50，UTC `50 23,4,8 * * *`）：带 x-cron-key；
//      engrave_followup_settings.enabled = false 时直接跳过（开关不用改 cron）。
//   ② 管理员手动：x-admin-passcode / x-admin-name，body 可选 {dry_run?: boolean, shop_ids?: string[]}。
//      dry_run = 只取数返回候选单，不写库、不写飞书（上线前逐单核对用）。手动不受 enabled 限制。
// 有问题（接口失败、飞书读写失败、上次成功检查超过 16 小时）发 FEISHU_BOT_WEBHOOK；正常不发。
import { isCronCaller } from "@/lib/cron-caller.server";
import { checkCoPasscode } from "@/lib/creator-orders.server";
import { loadSettings, runEngraveFollowup } from "@/lib/engrave-followup.server";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function postFeishu(title: string, lines: string[]) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  }).catch((e) => console.error("[engrave-followup] 飞书发送失败", (e as Error).message));
}

export const Route = createFileRoute("/api/public/hooks/engrave-followup-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const body = (await request.json().catch(() => ({}))) as { dry_run?: boolean; shop_ids?: string[] };
        const manual = !!request.headers.get("x-admin-passcode");
        if (manual) {
          const authErr = await checkCoPasscode(db, request, "", "管理员");
          if (authErr) return jsonRes({ error: authErr }, 401);
        } else if (!(await isCronCaller(request))) {
          return jsonRes({ error: "unauthorized" }, 401);
        }
        const dryRun = manual && !!body.dry_run;

        let settings;
        try {
          settings = await loadSettings(db);
        } catch (e) {
          await postFeishu("刻字订单跟进：任务失败", [(e as Error).message]);
          return jsonRes({ error: (e as Error).message }, 500);
        }
        if (!manual && !settings.enabled) return jsonRes({ skipped: "disabled" });

        // 防重入：上一轮 5 分钟内未结束就跳过
        if (!dryRun) {
          if (settings.running_until && Date.parse(settings.running_until) > Date.now()) return jsonRes({ skipped: "running" });
          await db.from("engrave_followup_settings").update({ running_until: new Date(Date.now() + 5 * 60_000).toISOString() }).eq("id", 1);
        }
        const stale = !manual && settings.last_ok_at && Date.now() - Date.parse(settings.last_ok_at) > 16 * 3600_000 // 夜间 16:50→07:50 本来就隔 15 小时
          ? `上次成功检查是 ${new Date(Date.parse(settings.last_ok_at) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}（北京），中间有漏跑或失败`
          : null;

        let report;
        try {
          report = await runEngraveFollowup(db, { dryRun, shopIds: body.shop_ids, settings });
        } catch (e) {
          report = { problems: [(e as Error).message] } as { problems: string[] };
        }
        const ok = report.problems.length === 0; // 漏跑提醒本身不算本轮失败
        if (stale) report.problems.unshift(stale);
        if (!dryRun) {
          await db.from("engrave_followup_settings").update({
            running_until: null,
            last_run_at: new Date().toISOString(),
            ...(ok ? { last_ok_at: new Date().toISOString() } : {}),
            last_report: report,
          }).eq("id", 1);
          if (report.problems.length) await postFeishu("刻字订单跟进：需处理", report.problems.slice(0, 20));
        }
        return jsonRes(report);
      },
    },
  },
});
