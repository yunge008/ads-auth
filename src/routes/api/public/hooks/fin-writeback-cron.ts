// TK 营收利润表回写飞书（pg_cron，带 x-cron-key）：body {scope:"current"} 本月 / {scope:"previous2"} 上 2 个月。
// 未排定时：2026-12-23 负责人定只在页面点「回写」、弹窗确认后写。
// fin_settings.writeback_enabled = false 时直接返回，不读不写飞书。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb, sgDate } from "@/lib/creator-orders.server";
import { writeback } from "@/lib/fin-panel.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** 新加坡当前月往前 n 个月 */
function monthBack(n: number): string {
  const [y, m] = sgDate().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
}

export const Route = createFileRoute("/api/public/hooks/fin-writeback-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const t0 = Date.now();
        const b = (await request.json().catch(() => ({}))) as { scope?: string };
        const months = b.scope === "previous2" ? [monthBack(1), monthBack(2)] : [monthBack(0)];
        try {
          const r = await writeback(adminDb(), { months, skipStale: true });
          return jsonRes({ ok: true, elapsed_ms: Date.now() - t0, months, ...r });
        } catch (e) {
          return jsonRes({ ok: false, elapsed_ms: Date.now() - t0, months, error: e instanceof Error ? e.message : String(e) }, 500);
        }
      },
    },
  },
});
