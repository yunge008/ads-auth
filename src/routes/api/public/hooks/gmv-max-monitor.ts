// GMV MAX监控规则 页面接口。鉴权：x-admin-passcode，需「GMV MAX监控规则」页面权限或管理员。
// POST body:
//   {action:"compute", country, params?}          按当前（或传入试算的）参数算 7 条规则 + 重分组
//   {action:"run_step", cursor}                    立即跑一轮快照（分步 ≤20 秒，返回 next 续跑）
//   {action:"backfill_step", country, days, cursor} 回补完整日到 co_daily（分步）
//   {action:"settings", countries?, params?}       保存设置
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { backfillStep, cleanParams, compute, currentSlot, GMM_TAB, runSteps } from "@/lib/gmv-max-monitor.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/gmv-max-monitor")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const db = adminDb();
        const authErr = await checkCoPasscode(db, request, GMM_TAB, "GMV MAX监控规则");
        if (authErr) return jsonRes({ error: authErr }, 401);
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        // 1221.713：手动刷新 / 回补 / 改设置（写库、调 TikTok）只给管理员；查看（compute）按页面权限
        if (body.action !== "compute") {
          const adminErr = await checkCoPasscode(db, request, "", "管理员");
          if (adminErr) return jsonRes({ error: adminErr }, 403);
        }
        try {
          switch (body.action) {
            case "compute":
              return jsonRes(await compute(db, String(body.country || "MX-AR"), body.params));
            case "run_step": {
              // 手动刷新用本轮时刻：与定时同一份快照（同一 snap_at 覆盖写）
              const r = await runSteps(db, currentSlot(), Number(body.cursor) || 0, Date.now() + 20_000);
              return jsonRes(r);
            }
            case "backfill_step": {
              const days = (Array.isArray(body.days) ? body.days : []).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
              if (!days.length || days.length > 31) return jsonRes({ error: "days 需 1–31 个日期" }, 400);
              const r = await backfillStep(db, String(body.country || "MX-AR"), days, Number(body.cursor) || 0, Date.now() + 20_000);
              return jsonRes(r);
            }
            case "settings": {
              const patch: Record<string, unknown> = { id: 1, updated_at: new Date().toISOString() };
              if (body.params) patch.params = cleanParams(body.params);
              if (Array.isArray(body.countries))
                patch.countries = (body.countries as unknown[]).map(String).filter(Boolean).slice(0, 20);
              const { error } = await db.from("gmm_settings").upsert(patch);
              if (error) throw new Error(error.message);
              return jsonRes({ ok: true, ...patch });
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
