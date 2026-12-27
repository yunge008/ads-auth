// 归因结果「预估毛利」（仅管理员）：默认 = 读所选月份已算好的结果 + 需要重算的 站点×月份；refresh = 重算一个 站点×月份；定时任务 = 预算过期的，算完存库
import { createFileRoute } from "@tanstack/react-router";
import { cronMargin, loadMargin, refreshMargin } from "@/lib/attr-margin.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const isMonth = (m: unknown): m is string => typeof m === "string" && /^20\d{2}-\d{2}$/.test(m);

export const Route = createFileRoute("/api/public/hooks/attr-margin")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as { action?: string; months?: unknown[]; site?: string; month?: string };
          const db = adminDb();
          if (b.action === "cron") {
            if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
            const t0 = Date.now(), r = await cronMargin(db);
            return jsonRes({ ok: !r.errors.length, elapsed_ms: Date.now() - t0, ...r });
          }
          const err = await checkCoPasscode(db, request, "");
          if (err) return jsonRes({ error: err }, 401);
          if (b.action === "refresh") {
            if (!isMonth(b.month) || typeof b.site !== "string" || !b.site) return jsonRes({ error: "缺站点或月份" }, 400);
            return jsonRes(await refreshMargin(db, { site: b.site, month: b.month }));
          }
          return jsonRes(await loadMargin(db, (Array.isArray(b.months) ? b.months : []).filter(isMonth).slice(0, 24)));
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
