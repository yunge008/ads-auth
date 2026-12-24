// TK 营收利润表面板：load = 库内月度事实 + 飞书配置（只读）；days = 近 30 天按日事实 + 飞书配置；writeback = 回写指定 月份×站点（仅管理员，且 fin_settings 开启后才写；dry = 只返回会写哪些行）
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { loadDays, loadPanel, writeback } from "@/lib/fin-panel.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/fin-panel")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as { action?: string; months?: string[]; sites?: string[]; dry?: boolean; allowMissing?: boolean };
          const months = (Array.isArray(b.months) ? b.months : []).filter((m) => /^20\d{2}-\d{2}$/.test(m)).slice(0, 24);
          const db = adminDb();
          const err = await checkCoPasscode(db, request, b.action === "writeback" ? "" : "fin-report", "营收利润表");
          if (err) return jsonRes({ error: err }, 401);
          if (b.action === "writeback") {
            if (!months.length) return jsonRes({ error: "没有选月份" }, 400);
            const sites = (Array.isArray(b.sites) ? b.sites : []).filter((s) => typeof s === "string" && s).slice(0, 30);
            if (!sites.length) return jsonRes({ error: "没有选站点" }, 400);
            return jsonRes(await writeback(db, { months, sites, dry: b.dry !== false, allowMissing: b.allowMissing === true }));
          }
          if (b.action === "days") return jsonRes(await loadDays(db));
          return jsonRes(await loadPanel(db, months));
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
