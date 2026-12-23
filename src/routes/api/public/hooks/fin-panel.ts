// TK 财务订单面板：load = 库内月度事实 + 飞书配置（只读）；writeback = 立即回写（仅管理员，且 fin_settings 开启后才写）
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { loadPanel, writeback } from "@/lib/fin-panel.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/fin-panel")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as { action?: string; months?: string[] };
          const months = (Array.isArray(b.months) ? b.months : []).filter((m) => /^20\d{2}-\d{2}$/.test(m)).slice(0, 13);
          const db = adminDb();
          const err = await checkCoPasscode(db, request, b.action === "writeback" ? "" : "fin-report", "财务订单");
          if (err) return jsonRes({ error: err }, 401);
          if (b.action === "writeback") {
            if (!months.length) return jsonRes({ error: "没有选月份" }, 400);
            return jsonRes(await writeback(db, months));
          }
          return jsonRes(await loadPanel(db, months));
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
